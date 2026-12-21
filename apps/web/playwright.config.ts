// Browser tests of S1-09 (docs/specs/S1-09-web.md section 7). Not part of `npm test`: they need the
// whole stack behind Caddy (web, api, worker, payment-mock, PostgreSQL, Redis, Mailpit) with the seed
// loaded, the admin user included:
//   E2E_BASE_URL=http://localhost:8080 E2E_MAILPIT_URL=http://127.0.0.1:8025 \
//   E2E_ADMIN_PASSWORD=<password of ADMIN_PASSWORD_HASH> npm run test:e2e -w @flashmart/web
// Project "stack" needs everything running. Project "api-down" runs after the api has been stopped
// (AC-S1-09-08, AC-S1-09-09): npm run test:e2e:api-down -w @flashmart/web
// E2E_BROWSER_CHANNEL=chrome or msedge uses an installed browser instead of the Playwright Chromium.
import { defineConfig, devices } from '@playwright/test';

const channel = process.env['E2E_BROWSER_CHANNEL'];
const browser = channel === undefined || channel === '' ? {} : { channel };

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results',
  // One shared stack and one database: tests run one after the other.
  workers: 1,
  fullyParallel: false,
  // AC-S1-09-01 asks for three runs in a row without retry.
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:8080',
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'stack',
      testIgnore: /api-down\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'], ...browser },
    },
    {
      name: 'api-down',
      testMatch: /api-down\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'], ...browser },
    },
  ],
});
