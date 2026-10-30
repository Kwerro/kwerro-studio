// SPDX-License-Identifier: GPL-3.0-or-later

import { defineConfig } from 'vitest/config';

/**
 * Integration tests run against real services (mongod via
 * mongodb-memory-server, which downloads a server binary on first use).
 */
export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.integration.test.ts', 'apps/*/src/**/*.integration.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
