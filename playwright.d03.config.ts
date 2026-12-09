import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/performance",
  testMatch: "d03-memory.spec.ts",
  workers: 1,
  use: { browserName: "chromium" },
  reporter: "list",
});
