import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import {
  buildNpmPurl,
  mergeBundleAttributionIntoCycloneDX,
  parsePnpmLockPackages,
} from "./lib/bundle-sbom.mjs";

const tempDirs = [];

function makeFixtureRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vibress-sbom-test-"));
  tempDirs.push(root);

  const writeJson = (rel, obj) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(obj, null, 2));
  };
  const writeFile = (rel, content) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return `sha256:${crypto.createHash("sha256").update(Buffer.from(content)).digest("hex")}`;
  };

  writeJson("node_modules/.pnpm/ws@8.23.1/node_modules/ws/package.json", {
    name: "ws",
    version: "8.23.1",
    license: "MIT",
  });
  writeFile("node_modules/.pnpm/ws@8.23.1/node_modules/ws/index.js", "export const ws = 8231;\n");

  writeJson("node_modules/.pnpm/ws@7.5.10/node_modules/ws/package.json", {
    name: "ws",
    version: "7.5.10",
    license: "MIT",
  });
  writeFile("node_modules/.pnpm/ws@7.5.10/node_modules/ws/index.js", "export const ws = 7510;\n");

  writeJson("node_modules/.pnpm/@fastify+cors@10.0.1/node_modules/@fastify/cors/package.json", {
    name: "@fastify/cors",
    version: "10.0.1",
    license: "MIT",
  });
  writeFile("node_modules/.pnpm/@fastify+cors@10.0.1/node_modules/@fastify/cors/index.js", "export default {};\n");

  writeJson("node_modules/argon2/package.json", {
    name: "argon2",
    version: "0.45.2",
    license: "MIT",
  });

  writeJson("node_modules/.pnpm/unused-pkg@1.0.0/node_modules/unused-pkg/package.json", {
    name: "unused-pkg",
    version: "1.0.0",
    license: "ISC",
  });
  writeFile("node_modules/.pnpm/unused-pkg@1.0.0/node_modules/unused-pkg/index.js", "export const unused = 1;\n");

  writeJson("packages/security/package.json", {
    name: "@vibress/security",
    version: "1.0.0",
    license: "Apache-2.0",
  });
  writeFile("packages/security/src/index.ts", "export const ok = true;\n");

  const mainHash = writeFile("apps/api/dist/main.js", "// bundled main\n");
  const chunkHash = writeFile("apps/api/dist/chunk-dynamic.js", "// dynamic chunk\n");

  const lockText = `lockfileVersion: '9.0'
packages:
  'ws@8.23.1':
    resolution: {integrity: sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==}
  'ws@7.5.10':
    resolution: {integrity: sha512-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB==}
  '@fastify/cors@10.0.1':
    resolution: {integrity: sha512-CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC==}
  'argon2@0.45.2':
    resolution: {integrity: sha512-DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD==}
  'unused-pkg@1.0.0':
    resolution: {integrity: sha512-EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE==}
`;

  const baseBom = {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    metadata: { component: { type: "application", name: "vibress-api" } },
    components: [
      { type: "library", name: "libcrypto3", version: "3.5.10-r0", purl: "pkg:apk/alpine/libcrypto3@3.5.10-r0" },
      { type: "library", name: "argon2", version: "0.45.2", purl: "pkg:npm/argon2@0.45.2" },
    ],
  };

  return { root, mainHash, chunkHash, lockPackages: parsePnpmLockPackages(lockText), baseBom };
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

test("maps multiple versions, scoped packages, dynamic chunks, workspace packages, and external native argon2 without duplicate purls", () => {
  const { root, mainHash, chunkHash, lockPackages, baseBom } = makeFixtureRepo();
  const { bom, summary } = mergeBundleAttributionIntoCycloneDX({
    bom: baseBom,
    repoRoot: root,
    lockPackages,
    componentDirRel: "apps/api",
    attribution: {
      schemaVersion: 1,
      bundler: "esbuild",
      component: "api",
      outputs: [
        {
          output: "apps/api/dist/main.js",
          sha256: mainHash,
          inputs: [
            "node_modules/.pnpm/ws@8.23.1/node_modules/ws/index.js",
            "node_modules/.pnpm/@fastify+cors@10.0.1/node_modules/@fastify/cors/index.js",
            "packages/security/src/index.ts",
          ],
          externals: ["argon2"],
        },
        {
          output: "apps/api/dist/chunk-dynamic.js",
          sha256: chunkHash,
          inputs: ["node_modules/.pnpm/ws@7.5.10/node_modules/ws/index.js"],
          externals: [],
        },
      ],
    },
  });

  assert.equal(summary.matchedExistingCount, 1);
  assert.equal(summary.addedCount, 4);
  const purls = bom.components.map((c) => c.purl);
  assert.ok(purls.includes("pkg:apk/alpine/libcrypto3@3.5.10-r0"));
  assert.ok(purls.includes("pkg:npm/argon2@0.45.2"));
  assert.ok(purls.includes("pkg:npm/ws@8.23.1"));
  assert.ok(purls.includes("pkg:npm/ws@7.5.10"));
  assert.ok(purls.includes(buildNpmPurl("@fastify/cors", "10.0.1")));
  assert.ok(purls.includes(buildNpmPurl("@vibress/security", "1.0.0")));
  assert.ok(!purls.includes("pkg:npm/unused-pkg@1.0.0"));
  assert.equal(purls.filter((p) => p === "pkg:npm/argon2@0.45.2").length, 1);
  assert.match(bom.metadata.component.properties.find((p) => p.name === "vibress:bundle:outputsSha256")?.value ?? "", /^sha256:[0-9a-f]{64}$/);
});

test("fails closed on absent package.json metadata", () => {
  const { root, mainHash, lockPackages, baseBom } = makeFixtureRepo();
  fs.mkdirSync(path.join(root, "node_modules/mystery"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules/mystery/index.js"), "export default 1;");
  assert.throws(
    () =>
      mergeBundleAttributionIntoCycloneDX({
        bom: baseBom,
        repoRoot: root,
        lockPackages,
        componentDirRel: "apps/api",
        attribution: {
          schemaVersion: 1,
          bundler: "esbuild",
          component: "api",
          outputs: [{ output: "apps/api/dist/main.js", sha256: mainHash, inputs: ["node_modules/mystery/index.js"], externals: [] }],
        },
      }),
    /Unable to attribute bundled module/,
  );
});

test("fails closed on path traversal and unexpected packages missing from pnpm-lock.yaml", () => {
  const { root, mainHash, lockPackages, baseBom } = makeFixtureRepo();
  assert.throws(
    () =>
      mergeBundleAttributionIntoCycloneDX({
        bom: baseBom,
        repoRoot: root,
        lockPackages,
        componentDirRel: "apps/api",
        attribution: {
          schemaVersion: 1,
          bundler: "esbuild",
          component: "api",
          outputs: [{ output: "apps/api/dist/main.js", sha256: mainHash, inputs: ["../../etc/passwd"], externals: [] }],
        },
      }),
    /Path traversal rejected/,
  );

  fs.mkdirSync(path.join(root, "node_modules/rogue"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules/rogue/package.json"), JSON.stringify({ name: "rogue", version: "9.9.9" }));
  fs.writeFileSync(path.join(root, "node_modules/rogue/index.js"), "export default 1;");
  assert.throws(
    () =>
      mergeBundleAttributionIntoCycloneDX({
        bom: baseBom,
        repoRoot: root,
        lockPackages,
        componentDirRel: "apps/api",
        attribution: {
          schemaVersion: 1,
          bundler: "esbuild",
          component: "api",
          outputs: [{ output: "apps/api/dist/main.js", sha256: mainHash, inputs: ["node_modules/rogue/index.js"], externals: [] }],
        },
      }),
    /missing from pnpm-lock.yaml/,
  );
});

test("fails closed on tampered output hashes and empty/missing inventory", () => {
  const { root, lockPackages, baseBom } = makeFixtureRepo();
  assert.throws(
    () =>
      mergeBundleAttributionIntoCycloneDX({
        bom: baseBom,
        repoRoot: root,
        lockPackages,
        componentDirRel: "apps/api",
        attribution: {
          schemaVersion: 1,
          bundler: "esbuild",
          component: "api",
          outputs: [{ output: "apps/api/dist/main.js", sha256: `sha256:${"0".repeat(64)}`, inputs: ["packages/security/src/index.ts"], externals: [] }],
        },
      }),
    /Output hash mismatch/,
  );

  assert.throws(
    () =>
      mergeBundleAttributionIntoCycloneDX({
        bom: { ...baseBom, components: [] },
        repoRoot: root,
        lockPackages,
        componentDirRel: "apps/api",
        attribution: { schemaVersion: 1, bundler: "esbuild", component: "api", outputs: [] },
      }),
    /Invalid or empty base CycloneDX SBOM/,
  );
});
