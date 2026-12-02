import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(async () => {
  const { vibressBundleAttributionPlugin } = await import(
    pathToFileURL(path.resolve(__dirname, "../../scripts/lib/vite-attribution-plugin.mjs")).href
  );
  return {
    plugins: [
      react(),
      vibressBundleAttributionPlugin("portal", path.resolve(__dirname, "../..")),
    ],
    base: "/portal/",
    server: {
      port: process.env.PORTAL_PORT ? parseInt(process.env.PORTAL_PORT) : 7781,
      host: "0.0.0.0",
    },
  };
});
