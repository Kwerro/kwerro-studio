// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import type { TestProject } from 'vitest/node';
import { quickjsWasmPath, shellPrelude } from '../../../../packages/shell/tooling/vite-plugin';

/*
 * Vitest global setup for the integration tests: bundles the shell worker the
 * way the app's build does (prelude included, dependencies bundled), so the
 * host can be tested with a real worker thread. Tests read the paths with
 * `inject('shellWorkerPath')` and `inject('quickjsWasmPath')`.
 */

declare module 'vitest' {
  export interface ProvidedContext {
    shellWorkerPath: string;
    quickjsWasmPath: string;
  }
}

export default async function setup(project: TestProject): Promise<() => void> {
  const outDir = mkdtempSync(join(tmpdir(), 'burrowly-shell-worker-'));
  await build({
    configFile: false,
    logLevel: 'warn',
    plugins: [shellPrelude()],
    ssr: { noExternal: true },
    build: {
      ssr: fileURLToPath(new URL('./worker.ts', import.meta.url)),
      outDir,
      emptyOutDir: true,
      rollupOptions: { output: { format: 'cjs', entryFileNames: 'shell-worker.cjs' } },
    },
  });
  project.provide('shellWorkerPath', join(outDir, 'shell-worker.cjs'));
  project.provide('quickjsWasmPath', quickjsWasmPath());
  return () => rmSync(outDir, { recursive: true, force: true });
}
