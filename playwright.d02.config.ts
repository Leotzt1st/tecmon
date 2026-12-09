import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/performance",
  workers: 1,
  use: { browserName: "chromium" },
  reporter: "list",
});
