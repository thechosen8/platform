import { defineConfig } from '@playwright/test';

// Page-flow tests for the web app (feature 003 onward). They live in `tests/`, apart from unit tests,
// and run only through `bun run --filter @chosen8/web test:e2e`, never through `bun run test`.
//
// One worker, always: the development machine is shared and a browser is a heavy job
// (constitution, "Development machine").
//
// No browser is downloaded. The tests drive a browser that is already installed, chosen by channel:
// Edge on Windows (as apps/demo's verify script does), Chrome elsewhere (GitHub's Ubuntu runners
// ship it). Set PLAYWRIGHT_CHANNEL to use another installed browser.
const channel = process.env['PLAYWRIGHT_CHANNEL'] ?? (process.platform === 'win32' ? 'msedge' : 'chrome');

// The stack under test is started by whoever runs the tests (quickstart, section A); the tests only
// need its address.
const baseURL = process.env['PLAYWRIGHT_BASE_URL'] ?? 'http://127.0.0.1:3001';

export default defineConfig({
  testDir: './tests',
  outputDir: './.tmp/playwright',
  workers: 1,
  fullyParallel: false,
  forbidOnly: process.env['CI'] !== undefined,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL,
    channel,
    headless: true,
    trace: 'retain-on-failure',
  },
});
