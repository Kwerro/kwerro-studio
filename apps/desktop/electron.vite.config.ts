// SPDX-License-Identifier: GPL-3.0-or-later

import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import { buildContentSecurityPolicy } from './src/main/security/csp';
import { quickjsWasm, shellPrelude } from '../../packages/shell/tooling/vite-plugin';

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

/**
 * Optional native addons that dependencies load inside try/catch and can do
 * without (ssh2 falls back to Node's crypto). They are not built (pnpm runs no
 * install scripts for them) and cannot be bundled, so each resolves to a
 * module that throws, taking the dependency's pure-JS path.
 */
const SKIPPED_NATIVE_ADDONS = [/^cpu-features$/, /\/sshcrypto\.node$/];

function skipOptionalNativeAddons(): Plugin {
  const stub = '\0burrowly:skipped-native-addon';
  return {
    name: 'burrowly:skip-optional-native-addons',
    enforce: 'pre',
    resolveId(source) {
      return SKIPPED_NATIVE_ADDONS.some((pattern) => pattern.test(source)) ? stub : null;
    },
    load(id) {
      return id === stub
        ? "throw new Error('Optional native addon is not bundled with Burrowly.');"
        : null;
    },
  };
}

/**
 * Native modules the app really ships. They cannot be bundled, so the main
 * bundle keeps a plain `require` for each. The driver loads them lazily inside
 * try/catch, so a missing or unloadable one only affects the feature that
 * needs it. Packaging copies a verified prebuilt copy into the app's
 * `node_modules` (see scripts/native-modules.mjs).
 */
const NATIVE_MODULES = ['kerberos'];

/*
 * Every other runtime dependency is bundled into `out/` (externalizeDeps:
 * false), so the packaged app ships no node_modules beyond NATIVE_MODULES.
 * That also keeps the sandboxed preload a single self-contained file, which
 * Electron's sandbox requires. `dependencies` and `optionalDependencies` in
 * package.json therefore mean "ships in the app", which is what the license
 * notices are generated from.
 */
export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // The shell host (a utility process) and its worker thread (Milestone 7).
          'shell-host': resolve(__dirname, 'src/shell-host/index.ts'),
          'shell-worker': resolve(__dirname, 'src/shell-host/worker.ts'),
          // The data host (a utility process): one per job (Milestone 8).
          'data-host': resolve(__dirname, 'src/data-host/index.ts'),
        },
        external: NATIVE_MODULES,
      },
    },
    plugins: [skipOptionalNativeAddons(), shellPrelude(), quickjsWasm()],
    // Only the release workflow's builds update themselves (see updateSupport in main).
    define: { __BURROWLY_RELEASE__: JSON.stringify(process.env['BURROWLY_RELEASE'] === '1') },
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          // The password prompt's window has its own, with one function (Milestone 7.5).
          'password-prompt': resolve(__dirname, 'src/preload/password-prompt.ts'),
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          'password-prompt': resolve(__dirname, 'src/renderer/password-prompt.html'),
        },
      },
    },
    plugins: [react(), tailwindcss(), contentSecurityPolicy()],
  },
});
