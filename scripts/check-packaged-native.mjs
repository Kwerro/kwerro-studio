#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Proves the native modules load inside a packaged app: runs the packaged
 * Electron binary as Node and resolves each module from the bundled main
 * script inside the asar, exactly as the MongoDB driver does at runtime.
 *
 * It also starts the shell's worker (Milestone 7) from inside the asar, as a
 * shell host does, and evaluates `1 + 1`: that proves the QuickJS engine, its
 * WebAssembly file and the prelude all load from the package.
 *
 *   node scripts/check-packaged-native.mjs [release-dir]
 *
 * Checks every unpacked app found under `release-dir` (default:
 * apps/desktop/release). Exits non-zero if none is found or one fails.
 *
 * A universal macOS app is checked in both halves: natively, and its x64 half
 * under Rosetta (`arch -x86_64`), so both copies of each native module load.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MODULES = ['kerberos'];

/** The executable of each unpacked app in (or at) a release folder. */
function* findApps(dir) {
  if (existsSync(join(dir, 'Kwerro Studio.app', 'Contents', 'Resources', 'app.asar'))) {
    yield join(dir, 'Kwerro Studio.app', 'Contents', 'MacOS', 'Kwerro Studio');
    return;
  }
  // Windows and Linux: the folder holds the executable next to resources/.
  if (process.platform !== 'darwin' && existsSync(join(dir, 'resources', 'app.asar'))) {
    yield join(dir, process.platform === 'win32' ? 'Kwerro Studio.exe' : 'kwerro-studio');
    return;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.endsWith('.app')) yield* findApps(join(dir, entry.name));
  }
}

const probe = `
const { createRequire } = require('node:module');
const path = require('node:path');
const load = createRequire(path.join(process.resourcesPath, 'app.asar', 'out', 'main', 'index.js'));
for (const name of ${JSON.stringify(MODULES)}) {
  const mod = load(name);
  console.log(name + ' ' + mod.version + ' loaded (' + process.platform + '-' + process.arch + ', Electron ' + process.versions.electron + ')');
}
`;

const shellProbe = `
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const dir = path.join(process.resourcesPath, 'app.asar', 'out', 'main');
const worker = new Worker(path.join(dir, 'shell-worker.js'), {
  workerData: { wasmPath: path.join(dir, 'quickjs.wasm'), stopFlag: new SharedArrayBuffer(4) },
});
const timer = setTimeout(() => { console.error('The shell worker did not answer.'); process.exit(1); }, 30000);
worker.on('error', (error) => { console.error('The shell worker failed: ' + error.message); process.exit(1); });
worker.on('message', (message) => {
  if (message.type === 'ready') {
    worker.postMessage({ type: 'evaluate', evaluationId: '00000000-0000-4000-8000-000000000000', code: '1 + 1', timeLimitMs: 10000, database: 'test' });
  } else if (message.type === 'result') {
    clearTimeout(timer);
    const ok = message.outcome.kind === 'value' && message.outcome.display.ejson === '{"$numberInt":"2"}';
    console.log('shell engine ' + (ok ? 'evaluated 1 + 1 = 2' : 'returned ' + JSON.stringify(message.outcome)) + ' (' + process.platform + '-' + process.arch + ')');
    process.exit(ok ? 0 : 1);
  }
});
`;

const releaseDir = process.argv[2] ?? join(ROOT, 'apps', 'desktop', 'release');
const apps = existsSync(releaseDir) ? [...findApps(releaseDir)] : [];
if (apps.length === 0) {
  console.error(`No unpacked app found under ${releaseDir}. Run \`pnpm package:dir\` first.`);
  process.exit(1);
}
/**
 * The CPU an unpacked Windows or Linux app was built for, from its folder's name
 * (`win-arm64-unpacked`, `linux-unpacked`...): electron-builder names x64 builds without one.
 */
function builtFor(executable) {
  return /-arm64-unpacked/.test(executable) ? 'arm64' : 'x64';
}

/** How to run an app: natively, and for a universal macOS app on Apple silicon, as x64 too. */
function* runners(executable) {
  if (process.platform !== 'darwin' && builtFor(executable) !== process.arch) {
    // An x64 runner cannot start an arm64 build (nor Linux the reverse); its own runner checks it.
    console.log(
      `Skipped ${executable}: built for ${builtFor(executable)}, not this ${process.arch} machine.`,
    );
    return;
  }
  yield { label: '', command: executable, prefix: [] };
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return;
  let archs;
  try {
    archs = execFileSync('lipo', ['-archs', executable], { encoding: 'utf8' });
  } catch {
    return;
  }
  if (archs.split(/\s+/).includes('x86_64')) {
    yield { label: ' (x64 under Rosetta)', command: 'arch', prefix: ['-x86_64', executable] };
  }
}

let failed = false;
for (const executable of apps) {
  for (const { label, command, prefix } of runners(executable)) {
    for (const [name, script] of [
      ['Native modules', probe],
      ['The shell engine', shellProbe],
    ]) {
      try {
        execFileSync(command, [...prefix, '-e', script], {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          stdio: 'inherit',
        });
      } catch {
        console.error(`${name} failed to load in ${executable}${label}.`);
        failed = true;
      }
    }
  }
}
process.exit(failed ? 1 : 0);
