import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Rollup/Vite plugin that records emitted JS/CSS bundle inputs and output SHA-256
 * hashes to `.vibress-build-meta/<component>-attribution.json` when
 * `VIBRESS_EMIT_BUNDLE_ATTRIBUTION=1` is set. Does not alter emitted bundle bytes.
 */
export function vibressBundleAttributionPlugin(component, repoRoot) {
  return {
    name: "vibress-bundle-attribution",
    apply: "build",
    writeBundle(options, bundle) {
      if (process.env.VIBRESS_EMIT_BUNDLE_ATTRIBUTION !== "1") {
        return;
      }
      const outDir = options.dir ? path.resolve(options.dir) : path.resolve(repoRoot, `apps/${component}/dist`);
      const outputs = [];
      for (const [fileName, asset] of Object.entries(bundle)) {
        if (asset.type !== "chunk") continue;
        const absOut = path.join(outDir, fileName);
        const relOut = path.relative(repoRoot, absOut).replace(/\\/g, "/");
        const content = fs.existsSync(absOut) ? fs.readFileSync(absOut) : Buffer.from(asset.code ?? "", "utf8");
        const sha256 = crypto.createHash("sha256").update(content).digest("hex");
        const inputs = (asset.moduleIds ?? [])
          .filter((id) => typeof id === "string" && !id.startsWith("\0"))
          .map((id) => id.split("?")[0])
          .map((id) => (path.isAbsolute(id) ? path.relative(repoRoot, id).replace(/\\/g, "/") : id.replace(/\\/g, "/")))
          .sort();
        outputs.push({
          output: relOut,
          sha256: `sha256:${sha256}`,
          inputs,
          externals: [],
        });
      }
      const metaDir = path.join(repoRoot, ".vibress-build-meta");
      fs.mkdirSync(metaDir, { recursive: true });
      fs.writeFileSync(
        path.join(metaDir, `${component}-attribution.json`),
        JSON.stringify({ schemaVersion: 1, bundler: "vite-rollup", component, outputs }, null, 2) + "\n",
      );
    },
  };
}
