import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e-platform",
  testMatch: "visual-builder-browser.spec.ts",
  timeout: 60 * 1000,
  expect: { timeout: 7000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
});
