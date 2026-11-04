// SPDX-License-Identifier: GPL-3.0-or-later

import { defineConfig } from 'vitest/config';
import { shellPrelude } from './packages/shell/tooling/vite-plugin.ts';

/**
 * Integration tests run against real services (mongod via
 * mongodb-memory-server, which downloads a server binary on first use).
 */
export default defineConfig({
  plugins: [shellPrelude()],
  test: {
    // Bundles the shell worker once, for tests that run it in a real worker thread.
    globalSetup: ['apps/desktop/src/shell-host/test-worker-build.ts'],
    include: ['packages/*/src/**/*.integration.test.ts', 'apps/*/src/**/*.integration.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
