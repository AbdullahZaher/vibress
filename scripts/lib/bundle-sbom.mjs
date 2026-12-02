import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SRI_ALG_MAP = {
  sha512: "SHA-512",
  sha384: "SHA-384",
  sha256: "SHA-256",
};

/**
 * Parse the `packages:` integrity map from `pnpm-lock.yaml` without external deps.
 * Returns a Map keyed by `${name}@${version}` -> `{ alg, content, sri }`.
 */
export function parsePnpmLockPackages(lockfileText) {
  const packages = new Map();
  const lines = lockfileText.split(/\r?\n/);
  let inPackages = false;
  let currentKey = null;

  for (const line of lines) {
    if (/^[a-zA-Z0-9_-]+:\s*$/.test(line)) {
      inPackages = line.trim() === "packages:";
      currentKey = null;
      continue;
    }
    if (!inPackages) continue;

    const pkgMatch = line.match(/^  (['"]?)([^'"\s][^'"]*?)\1:\s*$/);
    if (pkgMatch) {
      currentKey = pkgMatch[2];
      continue;
    }
    if (currentKey) {
      const integMatch = line.match(/^\s+resolution:\s*\{[^}]*integrity:\s*([a-z0-9]+)-([A-Za-z0-9+/=]+)/);
      if (integMatch) {
        const [, rawAlg, b64] = integMatch;
        const alg = SRI_ALG_MAP[rawAlg.toLowerCase()];
        if (alg) {
          const hex = Buffer.from(b64, "base64").toString("hex");
          // Strip optional peer suffix or tarball alias, keeping `<name>@<version>`
          const atIdx = currentKey.lastIndexOf("@");
          if (atIdx > 0) {
            const name = currentKey.slice(0, atIdx);
            const version = currentKey.slice(atIdx + 1).split("(")[0];
            packages.set(`${name}@${version}`, {
              alg,
              content: hex,
              sri: `${rawAlg}-${b64}`,
            });
          }
        }
        currentKey = null;
      }
    }
  }
  return packages;
}

function assertSafeContainedPath(repoRoot, candidatePath) {
  if (typeof candidatePath !== "string" || candidatePath.length === 0 || candidatePath.includes("\0")) {
    throw new Error(`Invalid module path: ${String(candidatePath)}`);
  }
  if (path.isAbsolute(candidatePath)) {
    throw new Error(`Absolute module path not allowed: ${candidatePath}`);
  }
  const normalized = path.posix.normalize(candidatePath.replace(/\\/g, "/"));
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`Path traversal rejected: ${candidatePath}`);
  }
  const realRoot = fs.realpathSync(repoRoot);
  const absPath = path.resolve(realRoot, normalized);
  if (!absPath.startsWith(realRoot + path.sep) && absPath !== realRoot) {
    throw new Error(`Path escapes repository root: ${candidatePath}`);
  }
  if (fs.existsSync(absPath)) {
    const realTarget = fs.realpathSync(absPath);
    if (!realTarget.startsWith(realRoot + path.sep) && realTarget !== realRoot) {
      throw new Error(`Symlink escapes repository root: ${candidatePath}`);
    }
  }
  return { absPath, normalized, realRoot };
}

function readPackageJsonAt(dirPath) {
  const pkgPath = path.join(dirPath, "package.json");
  if (!fs.existsSync(pkgPath)) return null;
  const raw = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  // Subdirectory ESM/CJS marker files (e.g. {"type":"module"}) do not define a package.
  if (raw.name === undefined && raw.version === undefined) {
    return null;
  }
  // Vendored sub-bundles inside `dist/compiled/` (e.g. Next.js compiled @opentelemetry/api,
  // @edge-runtime/cookies) are bundled inside their enclosing npm package in pnpm-lock.yaml.
  if (dirPath.replace(/\\/g, "/").includes("/dist/compiled/")) {
    return null;
  }
  if (typeof raw.name !== "string" || !raw.name || typeof raw.version !== "string" || !raw.version) {
    throw new Error(`Malformed package.json missing name/version at ${pkgPath}`);
  }
  return {
    name: raw.name,
    version: raw.version,
    license: typeof raw.license === "string" && raw.license ? raw.license : undefined,
  };
}

/**
 * Resolve a relative module path (from esbuild/Vite/Next attribution) to its
 * verified package identity and lockfile integrity.
 */
export function resolveModuleToPackage(modulePath, repoRoot, lockPackages) {
  const cleanPath = modulePath.split("?")[0];
  if (cleanPath.startsWith("node:") || cleanPath.startsWith("\0")) {
    return null;
  }
  const { absPath, normalized, realRoot } = assertSafeContainedPath(repoRoot, cleanPath);
  const isNodeModule = normalized.includes("node_modules/");

  let cursor = fs.existsSync(absPath) && fs.statSync(absPath).isDirectory() ? absPath : path.dirname(absPath);
  while (cursor.startsWith(realRoot + path.sep) || (!isNodeModule && cursor === realRoot)) {
    const pkg = readPackageJsonAt(cursor);
    if (pkg) {
      if (isNodeModule) {
        const lockKey = `${pkg.name}@${pkg.version}`;
        const lockInfo = lockPackages.get(lockKey);
        if (!lockInfo) {
          throw new Error(`Bundled npm package ${lockKey} is missing from pnpm-lock.yaml (${normalized})`);
        }
        return { ...pkg, kind: "npm", integrity: lockInfo };
      }
      return { ...pkg, kind: "workspace", integrity: null };
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  throw new Error(`Unable to attribute bundled module to any package.json: ${normalized}`);
}

/**
 * Resolve an externalized npm package name (e.g. `argon2`) from a component's
 * node_modules or root node_modules.
 */
export function resolveExternalPackage(pkgName, componentDirRel, repoRoot, lockPackages) {
  const candidates = [
    path.posix.join(componentDirRel, "node_modules", pkgName, "package.json"),
    path.posix.join("node_modules", pkgName, "package.json"),
    path.posix.join("packages/security/node_modules", pkgName, "package.json"),
  ];
  const pnpmStore = path.join(repoRoot, "node_modules/.pnpm");
  if (fs.existsSync(pnpmStore)) {
    for (const entry of fs.readdirSync(pnpmStore)) {
      if (entry.startsWith(`${pkgName}@`)) {
        candidates.push(path.posix.join("node_modules/.pnpm", entry, "node_modules", pkgName, "package.json"));
      }
    }
  }
  for (const rel of candidates) {
    const { absPath } = assertSafeContainedPath(repoRoot, rel);
    if (fs.existsSync(absPath)) {
      const pkg = readPackageJsonAt(path.dirname(absPath));
      if (!pkg) continue;
      const lockInfo = lockPackages.get(`${pkg.name}@${pkg.version}`);
      if (!lockInfo) {
        throw new Error(`External package ${pkg.name}@${pkg.version} is missing from pnpm-lock.yaml`);
      }
      return { ...pkg, kind: "npm", integrity: lockInfo };
    }
  }
  throw new Error(`External package ${pkgName} not found in node_modules for ${componentDirRel}`);
}

export function buildNpmPurl(name, version) {
  if (name.startsWith("@")) {
    const [scope, pkg] = name.split("/");
    return `pkg:npm/${encodeURIComponent(scope)}/${encodeURIComponent(pkg)}@${encodeURIComponent(version)}`;
  }
  return `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(version)}`;
}

/**
 * Extract Next.js webpack client/server chunk attribution + standalone `.nft.json`
 * traced dependencies from `apps/web/.next` and `.vibress-build-meta/web-webpack-*.json`.
 */
export function extractNextAttribution(repoRoot, appRel = "apps/web") {
  const nextDir = path.join(repoRoot, appRel, ".next");
  if (!fs.existsSync(nextDir)) {
    throw new Error(`Missing Next.js build directory at ${appRel}/.next`);
  }
  const outputs = [];
  for (const kind of ["client", "server"]) {
    const wpPath = path.join(repoRoot, ".vibress-build-meta", `web-webpack-${kind}.json`);
    if (fs.existsSync(wpPath)) {
      const wp = JSON.parse(fs.readFileSync(wpPath, "utf8"));
      if (Array.isArray(wp.outputs)) {
        outputs.push(...wp.outputs);
      }
    }
  }
  const nftFiles = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".nft.json")) nftFiles.push(full);
    }
  };
  const standaloneNext = path.join(nextDir, "standalone", appRel, ".next");
  if (fs.existsSync(standaloneNext)) walk(standaloneNext);

  for (const nftPath of nftFiles.sort()) {
    const raw = JSON.parse(fs.readFileSync(nftPath, "utf8"));
    const targetJs = nftPath.replace(/\.nft\.json$/, "");
    const relOut = path.relative(repoRoot, targetJs).replace(/\\/g, "/");
    const sha256 = fs.existsSync(targetJs)
      ? `sha256:${crypto.createHash("sha256").update(fs.readFileSync(targetJs)).digest("hex")}`
      : `sha256:${crypto.createHash("sha256").update(fs.readFileSync(nftPath)).digest("hex")}`;
    const nftDir = path.dirname(nftPath);
    const inputs = [];
    for (const f of raw.files ?? []) {
      const resolved = path.resolve(nftDir, f);
      const standalonePrefix = path.join(nextDir, "standalone") + path.sep;
      let relInput;
      if (resolved.startsWith(standalonePrefix)) {
        const tail = resolved.slice(standalonePrefix.length);
        const mapped = path.join(repoRoot, tail);
        relInput = path.relative(repoRoot, fs.existsSync(mapped) ? mapped : resolved).replace(/\\/g, "/");
      } else {
        relInput = path.relative(repoRoot, resolved).replace(/\\/g, "/");
      }
      if (!relInput.startsWith("..") && fs.existsSync(path.join(repoRoot, relInput))) {
        inputs.push(relInput);
      }
    }
    outputs.push({ output: relOut, sha256, inputs: [...new Set(inputs)].sort(), externals: [] });
  }

  return { schemaVersion: 1, bundler: "nextjs-webpack-and-standalone", component: "web", outputs };
}

/**
 * Merge attributed bundled JS packages into an existing CycloneDX SBOM without
 * losing or falsely deduplicating Trivy OS/filesystem components.
 */
export function mergeBundleAttributionIntoCycloneDX({
  bom,
  attribution,
  repoRoot,
  lockPackages,
  componentDirRel,
  verifyOutputFiles = true,
}) {
  if (!bom || bom.bomFormat !== "CycloneDX" || !Array.isArray(bom.components) || bom.components.length === 0) {
    throw new Error("Invalid or empty base CycloneDX SBOM");
  }
  if (!attribution || !Array.isArray(attribution.outputs) || attribution.outputs.length === 0) {
    throw new Error("Missing or empty bundle attribution outputs");
  }

  const resolvedPackages = new Map();
  const outputHashes = [];

  for (const out of attribution.outputs) {
    if (!out.output || !/^sha256:[0-9a-f]{64}$/.test(out.sha256 ?? "")) {
      throw new Error(`Invalid output digest entry for ${String(out?.output)}`);
    }
    if (verifyOutputFiles) {
      const { absPath } = assertSafeContainedPath(repoRoot, out.output);
      if (!fs.existsSync(absPath)) {
        throw new Error(`Missing emitted output file: ${out.output}`);
      }
      const actual = `sha256:${crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex")}`;
      if (actual !== out.sha256) {
        throw new Error(`Output hash mismatch for ${out.output}: expected ${out.sha256}, got ${actual}`);
      }
    }
    outputHashes.push(`${out.output}:${out.sha256}`);

    for (const inputPath of out.inputs ?? []) {
      const pkg = resolveModuleToPackage(inputPath, repoRoot, lockPackages);
      if (!pkg) continue;
      const key = `${pkg.name}@${pkg.version}`;
      if (!resolvedPackages.has(key)) {
        resolvedPackages.set(key, { ...pkg, outputs: new Set([`${out.output}@${out.sha256}`]) });
      } else {
        resolvedPackages.get(key).outputs.add(`${out.output}@${out.sha256}`);
      }
    }

    for (const extName of out.externals ?? []) {
      const pkg = resolveExternalPackage(extName, componentDirRel, repoRoot, lockPackages);
      const key = `${pkg.name}@${pkg.version}`;
      if (!resolvedPackages.has(key)) {
        resolvedPackages.set(key, { ...pkg, outputs: new Set([`${out.output}@${out.sha256}`]) });
      } else {
        resolvedPackages.get(key).outputs.add(`${out.output}@${out.sha256}`);
      }
    }
  }

  if (resolvedPackages.size === 0) {
    throw new Error("Bundle attribution resolved zero packages");
  }

  const emittedOutputsDigest =
    "sha256:" + crypto.createHash("sha256").update(outputHashes.sort().join("\n")).digest("hex");

  const nextBom = structuredClone(bom);
  const existingByPurl = new Map();
  for (const comp of nextBom.components) {
    if (typeof comp.purl === "string" && comp.purl) {
      existingByPurl.set(comp.purl, comp);
    }
  }

  let matchedExistingCount = 0;
  let addedCount = 0;

  for (const pkg of [...resolvedPackages.values()].sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`))) {
    const purl = buildNpmPurl(pkg.name, pkg.version);
    const outputsProp = [...pkg.outputs].sort().join(",");
    const existing = existingByPurl.get(purl);
    if (existing) {
      matchedExistingCount += 1;
      if (pkg.integrity) {
        const hashes = existing.hashes ?? [];
        if (!hashes.some((h) => h.alg === pkg.integrity.alg && h.content === pkg.integrity.content)) {
          hashes.push({ alg: pkg.integrity.alg, content: pkg.integrity.content });
        }
        existing.hashes = hashes;
      }
      existing.properties = [
        ...(existing.properties ?? []).filter(
          (p) => p.name !== "vibress:attribution:sources" && p.name !== "vibress:bundle:outputs",
        ),
        { name: "vibress:attribution:sources", value: "trivy-filesystem,bundle-attribution" },
        { name: "vibress:bundle:outputs", value: outputsProp },
      ];
      continue;
    }

    addedCount += 1;
    const entry = {
      type: "library",
      "bom-ref": purl,
      name: pkg.name,
      version: pkg.version,
      purl,
      properties: [
        { name: "vibress:attribution:sources", value: "bundle-attribution" },
        { name: "vibress:package:kind", value: pkg.kind },
        { name: "vibress:bundle:outputs", value: outputsProp },
      ],
    };
    if (pkg.integrity) {
      entry.hashes = [{ alg: pkg.integrity.alg, content: pkg.integrity.content }];
    }
    if (pkg.license) {
      entry.licenses = [{ license: { id: pkg.license } }];
    }
    nextBom.components.push(entry);
    existingByPurl.set(purl, entry);
  }

  nextBom.metadata = nextBom.metadata ?? {};
  nextBom.metadata.component = nextBom.metadata.component ?? { type: "application", name: attribution.component };
  nextBom.metadata.component.properties = [
    ...(nextBom.metadata.component.properties ?? []).filter(
      (p) => p.name !== "vibress:bundle:outputsSha256" && p.name !== "vibress:bundle:bundler",
    ),
    { name: "vibress:bundle:bundler", value: attribution.bundler },
    { name: "vibress:bundle:outputsSha256", value: emittedOutputsDigest },
  ];

  return {
    bom: nextBom,
    summary: {
      component: attribution.component,
      bundler: attribution.bundler,
      emittedOutputsDigest,
      bundledPackagesCount: resolvedPackages.size,
      matchedExistingCount,
      addedCount,
      totalComponents: nextBom.components.length,
    },
  };
}
