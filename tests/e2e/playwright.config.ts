import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  outputDir: '../../.local/playwright',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    actionTimeout: 12_000,
    navigationTimeout: 20_000,
    browserName: 'chromium',
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    baseURL:
      (!process.env.TASKFORGE_TEST_TOKEN && process.env.PAGES_TEST_URL) ||
      `http://127.0.0.1:${process.env.HTTP_PORT || '3000'}`,
  },
});
