// Alignment audit of every page (LOCAL copy only, port 3102).
//   npx playwright test -c playwright.align.config.mjs
// Uses the people of the last fast run (test-results/fast/people.json).
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e/audit",
  outputDir: "./test-results/align-artifacts",
  workers: 5,
  fullyParallel: true,
  retries: 0,
  timeout: 30 * 60 * 1000,
  expect: { timeout: 15000 },
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:3102",
    headless: true,
    channel: "chromium",
    reducedMotion: "reduce",
    viewport: { width: 1366, height: 768 },
    actionTimeout: 15000,
    navigationTimeout: 30000,
    timezoneId: "Asia/Manila",
    locale: "en-PH",
    video: "off",
  },
});
