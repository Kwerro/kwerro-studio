// SPDX-License-Identifier: GPL-3.0-or-later

import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import { buildContentSecurityPolicy } from './src/main/security/csp';

/**
 * Injects the Content-Security-Policy meta tag into index.html. Production
 * builds get the strict policy; the dev server gets the minimum relaxations
 * Vite's HMR and React Refresh need (inline preamble + websocket).
 */
function contentSecurityPolicy(): Plugin {
  let isDev = false;
  return {
    name: 'burrowly:csp',
    configResolved(config) {
      isDev = config.command === 'serve';
    },
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: buildContentSecurityPolicy({ dev: isDev }),
          },
          injectTo: 'head-prepend',
        },
      ];
    },
  };
}

/*
 * Every runtime dependency is bundled into `out/` (externalizeDeps: false), so
 * the packaged app ships no node_modules. That also keeps the sandboxed
 * preload a single self-contained file, which Electron's sandbox requires.
 * `dependencies` in package.json therefore means "ships in the app", which is
 * what the license notices are generated from.
 */
export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
      },
    },
    plugins: [react(), contentSecurityPolicy()],
  },
});
