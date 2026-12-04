// FAST end-to-end run of every main function through the UI (2026-12-04),
// LOCAL stack only, on a restored copy of live (scripts: see e2e/fast/README.md).
//
//   npx playwright test -c playwright.fast.config.mjs
//
// Headless, production build (port 3102), each role signs in once (sessions in
// test-results/fast/auth), scenarios in parallel (one file = one worker, own
// people), trace / screenshot / video only on failure, short timeouts.
import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_FAST_PORT || 3102);

export default defineConfig({
  testDir: "./e2e/fast",
  outputDir: "./test-results/fast-artifacts",
  globalSetup: "./e2e/fast/global-setup.mjs",
  fullyParallel: false,
  workers: Number(process.env.E2E_WORKERS || 4),
  retries: 0,
  timeout: 6 * 60 * 1000,
  expect: { timeout: 10000 },
  reporter: [["list"], ["json", { outputFile: "test-results/fast-results.json" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${PORT}`,
    headless: true,
    channel: "chromium",
    reducedMotion: "reduce",
    viewport: { width: 1366, height: 900 },
    actionTimeout: 10000,
    navigationTimeout: 20000,
    timezoneId: "Asia/Manila",
    locale: "en-PH",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    // 1. accounts first: every later scenario uses the people it creates.
    { name: "p1-accounts", testMatch: /s1-accounts\.spec\.mjs/ },
    // 2, 3 and 5a (the substitution, assigned before payroll) in parallel; payroll (4) reads what they leave.
    { name: "p1", testMatch: /s([23]|5a)-.*\.spec\.mjs/, dependencies: ["p1-accounts"] },
    { name: "p1-payroll", testMatch: /s4-.*\.spec\.mjs/, dependencies: ["p1"] },
    { name: "p2", testMatch: /s(5b|[6-9]|10)-.*\.spec\.mjs/, dependencies: ["p1-payroll"] },
  ],
  webServer: {
    command: "node e2e/attendance/prod-server.mjs",
    env: { E2E_ATT_PORT: String(PORT) },
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: true,
    timeout: 10 * 60 * 1000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
