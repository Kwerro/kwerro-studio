// SPDX-License-Identifier: GPL-3.0-or-later

import { defineConfig } from '@playwright/test';

/**
 * Screenshots for the README and kwerro.com, taken from the built app with
 * sample data: `pnpm build`, then `pnpm --filter @kwerro/desktop screenshots`.
 * Not part of the E2E suite. Images land in screens/out/.
 */
export default defineConfig({
  testDir: './screens',
  timeout: 180_000,
  workers: 1,
  reporter: 'list',
});
