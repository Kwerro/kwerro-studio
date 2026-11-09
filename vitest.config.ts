// SPDX-License-Identifier: GPL-3.0-or-later

import { defineConfig } from 'vitest/config';
import { shellPrelude } from './packages/shell/tooling/vite-plugin.ts';

export default defineConfig({
  // The shell engine imports the bundled prelude (Milestone 7).
  plugins: [shellPrelude()],
  test: {
    include: [
      'packages/*/src/**/*.test.{ts,tsx}',
      'apps/*/src/**/*.test.{ts,tsx}',
      // The release workflow's scripts (Milestone 10).
      'scripts/*.test.mjs',
    ],
    // Integration tests need real services: `pnpm test:integration`.
    exclude: ['**/node_modules/**', '**/*.integration.test.ts'],
    environment: 'node',
  },
});
