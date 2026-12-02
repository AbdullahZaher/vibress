#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  extractNextAttribution,
  mergeBundleAttributionIntoCycloneDX,
  parsePnpmLockPackages,
} from "./lib/bundle-sbom.mjs";

const COMPONENT_DIRS = {
  api: "apps/api",
  worker: "apps/worker",
  web: "apps/web",
  admin: "apps/admin",
  portal: "apps/portal",
};

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const val = argv[i + 1];
    if (!key?.startsWith("--") || val === undefined) {
      throw new Error(`Invalid argument pair near ${String(key)}`);
    }
    args[key.slice(2)] = val;
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const component = args.component;
  const baseSbomPath = args["base-sbom"];
  const outputPath = args.output;
  const repoRoot = path.resolve(args["repo-root"] ?? process.cwd());
  const verifyFiles = args["no-verify-files"] !== "1";

  if (!component || !baseSbomPath || !outputPath) {
    throw new Error("Usage: generate-bundle-sbom.mjs --component <name> --base-sbom <path> --output <path>");
  }
  if (!COMPONENT_DIRS[component]) {
    throw new Error(`Unsupported JS bundle component: ${component}`);
  }

  const bom = JSON.parse(fs.readFileSync(baseSbomPath, "utf8"));
  const lockPackages = parsePnpmLockPackages(fs.readFileSync(path.join(repoRoot, "pnpm-lock.yaml"), "utf8"));

  let attribution;
  if (component === "web") {
    attribution = extractNextAttribution(repoRoot, "apps/web");
  } else {
    const metaPath = args.attribution ?? path.join(repoRoot, ".vibress-build-meta", `${component}-attribution.json`);
    if (!fs.existsSync(metaPath)) {
      throw new Error(`Missing bundle attribution file at ${metaPath}. Build with VIBRESS_EMIT_BUNDLE_ATTRIBUTION=1`);
    }
    attribution = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  }

  const { bom: merged, summary } = mergeBundleAttributionIntoCycloneDX({
    bom,
    attribution,
    repoRoot,
    lockPackages,
    componentDirRel: COMPONENT_DIRS[component],
    verifyOutputFiles: verifyFiles,
  });

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(merged, null, 2) + "\n");
  console.log(JSON.stringify(summary));
}

try {
  main();
} catch (err) {
  console.error(`generate-bundle-sbom failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
