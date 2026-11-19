import { defineConfig } from "@playwright/test";

// End-to-end tests for the main flows (npm run test:e2e).
// - Uses the Microsoft Edge already installed on this machine (channel
//   "msedge"), so no browser download is needed. Set E2E_BROWSER_CHANNEL=chrome
//   to use Google Chrome instead.
// - Runs against a production build on port 3100, so real security headers
//   and caching are what's tested.
// - e2e/global-setup.ts creates a throwaway workspace and users (marked
//   e2e-<run>@itest.workpilot.test); e2e/global-teardown.ts deletes them.
const PORT = 3100;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: process.env.E2E_BROWSER_CHANNEL ?? "msedge",
    headless: true,
    trace: "retain-on-failure",
  },
  webServer: {
    command: `npm run build && npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    timeout: 300_000,
    reuseExistingServer: false,
    stdout: "ignore",
    stderr: "pipe",
  },
});
