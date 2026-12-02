import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  transpilePackages: [
    "@vibress/theme-core",
    "@vibress/themes",
    "@vibress/themes-registry",
    "@vibress/api-contracts",
    "@vibress/i18n",
  ],
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, "../../"),
  webpack(config, { isServer }) {
    if (process.env.VIBRESS_EMIT_BUNDLE_ATTRIBUTION === "1") {
      config.plugins.push({
        apply(compiler) {
          compiler.hooks.afterEmit.tap("VibressNextBundleAttribution", (compilation) => {
            const outputs = [];
            for (const chunk of compilation.chunks) {
              const inputs = [];
              for (const mod of compilation.chunkGraph.getChunkModulesIterable(chunk)) {
                const res = mod.resource || mod.rootModule?.resource;
                if (typeof res === "string" && !res.startsWith("\0")) {
                  const clean = res.split("?")[0];
                  const rel = path.relative(repoRoot, clean).replace(/\\/g, "/");
                  if (!rel.startsWith("..")) inputs.push(rel);
                }
              }
              for (const file of chunk.files) {
                if (!file.endsWith(".js") && !file.endsWith(".mjs")) continue;
                const absOut = path.join(compilation.outputOptions.path, file);
                if (!fs.existsSync(absOut)) continue;
                const relOut = path.relative(repoRoot, absOut).replace(/\\/g, "/");
                if (relOut.startsWith("..")) continue;
                const sha256 = `sha256:${crypto.createHash("sha256").update(fs.readFileSync(absOut)).digest("hex")}`;
                outputs.push({ output: relOut, sha256, inputs: [...new Set(inputs)].sort(), externals: [] });
              }
            }
            const metaDir = path.join(repoRoot, ".vibress-build-meta");
            fs.mkdirSync(metaDir, { recursive: true });
            const kind = isServer ? "server" : "client";
            fs.writeFileSync(
              path.join(metaDir, `web-webpack-${kind}.json`),
              JSON.stringify({ schemaVersion: 1, bundler: `nextjs-webpack-${kind}`, component: "web", outputs }, null, 2) + "\n",
            );
          });
        },
      });
    }
    return config;
  },
};

export default nextConfig;
