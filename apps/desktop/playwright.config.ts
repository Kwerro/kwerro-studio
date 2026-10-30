// SPDX-License-Identifier: GPL-3.0-or-later

import { defineConfig } from '@playwright/test';

/** E2E tests drive the built app (`pnpm build` first) through Playwright's Electron support. */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: process.env['CI'] ? 1 : 0,
  workers: 1,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'retain-on-failure',
  },
});
