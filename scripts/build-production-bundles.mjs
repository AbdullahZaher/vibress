#!/usr/bin/env node
import * as esbuild from 'esbuild';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const EMIT_ATTRIBUTION = process.env.VIBRESS_EMIT_BUNDLE_ATTRIBUTION === '1';

const BANNER = {
  js: `import { createRequire as __createRequire } from "node:module";
import { fileURLToPath as __fileURLToPath } from "node:url";
import { dirname as __dirnameFunc } from "node:path";
const require = __createRequire(import.meta.url);
const __filename = __fileURLToPath(import.meta.url);
const __dirname = __dirnameFunc(__filename);`,
};

const COMMON_CONFIG = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  external: ['argon2'],
  banner: BANNER,
  sourcemap: false,
  metafile: EMIT_ATTRIBUTION,
};

async function buildAll() {
  console.log('Building production bundles with esbuild...');
  const start = Date.now();

  // Ensure output directories exist
  fs.mkdirSync('apps/api/dist', { recursive: true });
  fs.mkdirSync('apps/worker/dist', { recursive: true });
  fs.mkdirSync('packages/database/dist', { recursive: true });
  fs.mkdirSync('packages/domains/plugins/dist/runtime', { recursive: true });

  const results = await Promise.all([
    // 1. API entrypoint
    esbuild.build({
      ...COMMON_CONFIG,
      entryPoints: ['apps/api/src/main.ts'],
      outfile: 'apps/api/dist/main.js',
    }),
    // Operator preflight runs inside the exact production API image without
    // requiring pnpm, tsx, a writable repository, or a running database.
    esbuild.build({
      ...COMMON_CONFIG,
      entryPoints: ['scripts/plugins/preflight.ts'],
      outfile: 'apps/api/dist/plugins-preflight.js',
    }),
    // Offline signed operator release admission on API and Worker replicas.
    // No pnpm, tsx, DB connection or plugin import required at deployment time.
    esbuild.build({
      ...COMMON_CONFIG,
      entryPoints: ['scripts/plugins/admit.ts'],
      outfile: 'apps/api/dist/plugins-admit.js',
    }),
    esbuild.build({
      ...COMMON_CONFIG,
      entryPoints: ['scripts/plugins/admit.ts'],
      outfile: 'apps/worker/dist/plugins-admit.js',
    }),
    // 2. Worker entrypoint
    esbuild.build({
      ...COMMON_CONFIG,
      entryPoints: ['apps/worker/src/main.ts'],
      outfile: 'apps/worker/dist/main.js',
    }),
    // 3. Standalone migration entrypoint (built into both api dist and database dist)
    esbuild.build({
      ...COMMON_CONFIG,
      entryPoints: ['packages/database/src/migrate.ts'],
      outfile: 'apps/api/dist/migrate.js',
    }),
    esbuild.build({
      ...COMMON_CONFIG,
      entryPoints: ['packages/database/src/migrate.ts'],
      outfile: 'packages/database/dist/migrate.js',
    }),
    // 4. Tier 2 Isolated Plugin Sandbox Worker (compiled production artifact)
    esbuild.build({
      ...COMMON_CONFIG,
      entryPoints: ['packages/domains/plugins/src/runtime/tier2-sandbox-worker.ts'],
      outfile: 'apps/api/dist/tier2-sandbox-worker.js',
    }),
    esbuild.build({
      ...COMMON_CONFIG,
      entryPoints: ['packages/domains/plugins/src/runtime/tier2-sandbox-worker.ts'],
      outfile: 'apps/worker/dist/tier2-sandbox-worker.js',
    }),
    esbuild.build({
      ...COMMON_CONFIG,
      entryPoints: ['packages/domains/plugins/src/runtime/tier2-sandbox-worker.ts'],
      outfile: 'packages/domains/plugins/dist/runtime/tier2-sandbox-worker.js',
    }),
  ]);

  // Mark dist directories as native ES modules
  const esmPackageJson = JSON.stringify({ type: 'module' }, null, 2) + '\n';
  fs.writeFileSync('apps/api/dist/package.json', esmPackageJson);
  fs.writeFileSync('apps/worker/dist/package.json', esmPackageJson);
  fs.writeFileSync('packages/database/dist/package.json', esmPackageJson);

  if (EMIT_ATTRIBUTION) {
    fs.mkdirSync('.vibress-build-meta', { recursive: true });
    const componentOutputs = { api: [], worker: [] };
    for (const res of results) {
      if (!res?.metafile?.outputs) continue;
      for (const [outfile, info] of Object.entries(res.metafile.outputs)) {
        const normOut = outfile.replace(/\\/g, '/');
        const component = normOut.startsWith('apps/api/dist/')
          ? 'api'
          : normOut.startsWith('apps/worker/dist/')
            ? 'worker'
            : null;
        if (!component) continue;
        const sha256 = crypto
          .createHash('sha256')
          .update(fs.readFileSync(outfile))
          .digest('hex');
        componentOutputs[component].push({
          output: normOut,
          sha256: `sha256:${sha256}`,
          inputs: Object.keys(info.inputs || {}).sort(),
          externals: ['argon2'],
        });
      }
    }
    for (const [component, outputs] of Object.entries(componentOutputs)) {
      fs.writeFileSync(
        path.join('.vibress-build-meta', `${component}-attribution.json`),
        JSON.stringify({ schemaVersion: 1, bundler: 'esbuild', component, outputs }, null, 2) + '\n',
      );
    }
  }

  const duration = ((Date.now() - start) / 1000).toFixed(2);
  console.log(`Production bundles successfully built in ${duration}s.`);
}

buildAll().catch((err) => {
  console.error('Production bundle build failed:', err);
  process.exit(1);
});
