import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { vibressBundleAttributionPlugin } from "../../scripts/lib/vite-attribution-plugin.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    react(),
    vibressBundleAttributionPlugin("portal", path.resolve(__dirname, "../..")),
  ],
  base: "/portal/",
  server: {
    port: process.env.PORTAL_PORT ? parseInt(process.env.PORTAL_PORT) : 7781,
    host: "0.0.0.0",
  },
});
