// SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'vite';

/*
 * Build-time pieces of the shell (Milestone 7). The prelude (packages/shell)
 * runs inside QuickJS, so it is bundled into one script and imported as a
 * string; the QuickJS engine's WebAssembly file is copied next to the shell
 * host's bundle, where the worker reads it.
 */

const PRELUDE_ID = 'virtual:burrowly-shell-prelude';
const PRELUDE_ENTRY = fileURLToPath(new URL('../src/prelude/index.ts', import.meta.url));
/** The desktop app depends on the QuickJS packages, so they resolve from there. */
const DESKTOP_PACKAGE = fileURLToPath(
  new URL('../../../apps/desktop/package.json', import.meta.url),
);

/** The engine's WebAssembly file, as published by the pinned variant. */
export function quickjsWasmPath(): string {
  const require = createRequire(DESKTOP_PACKAGE);
  return require.resolve('@jitl/quickjs-wasmfile-release-asyncify/wasm');
}

/** `import prelude from 'virtual:burrowly-shell-prelude'` gives the bundled prelude's code. */
export function shellPrelude(): Plugin {
  const resolved = `\0${PRELUDE_ID}`;
  return {
    name: 'burrowly:shell-prelude',
    resolveId(source) {
      return source === PRELUDE_ID ? resolved : null;
    },
    async load(id) {
      if (id !== resolved) return null;
      const output = await build({
        configFile: false,
        logLevel: 'warn',
        build: {
          write: false,
          minify: false,
          target: 'es2023',
          lib: { entry: PRELUDE_ENTRY, formats: ['iife'], name: 'burrowlyPrelude' },
        },
      });
      const outputs = Array.isArray(output) ? output : [output];
      const chunk = outputs
        .flatMap((result) => ('output' in result ? result.output : []))
        .find((item) => item.type === 'chunk');
      if (!chunk) throw new Error('The shell prelude did not build.');
      for (const moduleId of chunk.moduleIds) {
        if (!moduleId.startsWith('\0')) this.addWatchFile(moduleId);
      }
      return `export default ${JSON.stringify(chunk.code)};`;
    },
  };
}

/** Copies the engine's WebAssembly file into the main bundle's folder as `quickjs.wasm`. */
export function quickjsWasm(): Plugin {
  return {
    name: 'burrowly:quickjs-wasm',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'quickjs.wasm',
        source: readFileSync(quickjsWasmPath()),
      });
    },
  };
}
