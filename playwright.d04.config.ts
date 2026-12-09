import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/d04",
  workers: 1,
  timeout: 120000,
  use: { browserName: "chromium" },
});
