// Screen recording of the 2026-12-04 panel revisions (LOCAL copy only, port 3102).
//   npx playwright test -c playwright.record.config.mjs
// Uses the people of the last fast run (test-results/fast/people.json).
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e/record",
  outputDir: "./test-results/record-artifacts",
  workers: 1,
  retries: 0,
  timeout: 15 * 60 * 1000,
  expect: { timeout: 15000 },
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:3102",
    headless: true,
    channel: "chromium",
    viewport: { width: 1366, height: 768 },
    deviceScaleFactor: 1,
    actionTimeout: 15000,
    navigationTimeout: 30000,
    timezoneId: "Asia/Manila",
    locale: "en-PH",
    launchOptions: { slowMo: 250 },
    video: "off",
  },
});
