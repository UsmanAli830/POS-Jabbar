import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests. They run against a seeded test copy of the app:
 *
 *     node tools/ui-check/run.js        (runs these too)
 *
 * or against any running copy with PW_BASE_URL=http://127.0.0.1:PORT npx playwright test
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.PW_BASE_URL || 'http://localhost:5173',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
});
