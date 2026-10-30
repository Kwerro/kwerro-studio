#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Fails if any source file is missing the SPDX license header in its first
 * three lines. Run by `pnpm lint` and in CI.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HEADER = 'SPDX-License-Identifier: GPL-3.0-or-later';
const EXTENSIONS = /\.(?:[cm]?[jt]sx?|css)$/;
const SKIP_DIRS = new Set([
  'node_modules',
  'out',
  'dist',
  'release',
  'coverage',
  'test-results',
  'playwright-report',
  '.git',
  'graphify-out',
]);

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(join(dir, entry.name));
    } else if (EXTENSIONS.test(entry.name)) {
      yield join(dir, entry.name);
    }
  }
}

const missing = [];
for (const file of walk(ROOT)) {
  const head = readFileSync(file, 'utf8').split('\n', 3).join('\n');
  if (!head.includes(HEADER)) missing.push(relative(ROOT, file));
}

if (missing.length > 0) {
  console.error(`Missing "${HEADER}" header in:\n  ${missing.join('\n  ')}`);
  process.exit(1);
}
console.log('SPDX headers: OK');
