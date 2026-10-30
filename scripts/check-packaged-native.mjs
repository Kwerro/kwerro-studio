#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Proves the native modules load inside a packaged app: runs the packaged
 * Electron binary as Node and resolves each module from the bundled main
 * script inside the asar, exactly as the MongoDB driver does at runtime.
 *
 *   node scripts/check-packaged-native.mjs [release-dir]
 *
 * Checks every unpacked app found under `release-dir` (default:
 * apps/desktop/release). Exits non-zero if none is found or one fails.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MODULES = ['kerberos'];

/** The executable of each unpacked app in (or at) a release folder. */
function* findApps(dir) {
  if (existsSync(join(dir, 'Burrowly.app', 'Contents', 'Resources', 'app.asar'))) {
    yield join(dir, 'Burrowly.app', 'Contents', 'MacOS', 'Burrowly');
    return;
  }
  // Windows and Linux: the folder holds the executable next to resources/.
  if (process.platform !== 'darwin' && existsSync(join(dir, 'resources', 'app.asar'))) {
    yield join(dir, process.platform === 'win32' ? 'Burrowly.exe' : 'burrowly');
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

const releaseDir = process.argv[2] ?? join(ROOT, 'apps', 'desktop', 'release');
const apps = existsSync(releaseDir) ? [...findApps(releaseDir)] : [];
if (apps.length === 0) {
  console.error(`No unpacked app found under ${releaseDir}. Run \`pnpm package:dir\` first.`);
  process.exit(1);
}
let failed = false;
for (const executable of apps) {
  try {
    execFileSync(executable, ['-e', probe], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'inherit',
    });
  } catch {
    console.error(`Native modules failed to load in ${executable}.`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
