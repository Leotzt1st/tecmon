import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/performance",
  testMatch: "d03f-*.spec.ts",
  workers: 1,
  use: { browserName: "chromium", channel: "chrome" },
});
