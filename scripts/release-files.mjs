#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The release workflow's file work, run over the folder of a release's files:
 *
 *   node scripts/release-files.mjs staging <dir> <percent>
 *     Sets `stagingPercentage` in every latest*.yml: that share of installs is
 *     offered the update first (electron-updater picks by a stable random id).
 *
 *   node scripts/release-files.mjs checksums <dir>
 *     Writes SHA256SUMS for every file of the release, as `sha256sum -c` reads it.
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Files that are not part of what is checksummed: the sums, their signature, update signatures. */
const NOT_SUMMED = /^SHA256SUMS(\.asc)?$|\.sig$/;

/** The files of a release folder, sorted, without subfolders. */
export function releaseFiles(dir) {
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isFile() && !NOT_SUMMED.test(name))
    .sort();
}

/** SHA256SUMS for the files of a folder: `<hex>  <name>` per line. */
export function checksums(dir) {
  return releaseFiles(dir)
    .map(
      (name) =>
        `${createHash('sha256')
          .update(readFileSync(join(dir, name)))
          .digest('hex')}  ${name}`,
    )
    .join('\n')
    .concat('\n');
}

/** A latest*.yml with its staging percentage set (replaced if present). */
export function withStaging(yml, percent) {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
    throw new Error('The staging percentage is a whole number from 0 to 100.');
  }
  const kept = yml.split('\n').filter((line) => !/^stagingPercentage:/.test(line));
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop();
  return `${kept.join('\n')}\nstagingPercentage: ${percent}\n`;
}

function main([command, dir, value]) {
  if (command === 'checksums' && dir) {
    if (releaseFiles(dir).length === 0) throw new Error(`${dir} holds no release files.`);
    writeFileSync(join(dir, 'SHA256SUMS'), checksums(dir));
    console.log(`SHA256SUMS: ${releaseFiles(dir).length} files`);
    return;
  }
  if (command === 'staging' && dir && value !== undefined) {
    const percent = Number(value);
    const ymls = readdirSync(dir).filter((file) => /^latest.*\.yml$/.test(file));
    if (ymls.length === 0) throw new Error(`${dir} holds no latest*.yml.`);
    for (const name of ymls) {
      const path = join(dir, name);
      writeFileSync(path, withStaging(readFileSync(path, 'utf8'), percent));
      console.log(`${name}: offered to ${percent}% first`);
    }
    return;
  }
  console.error('Usage: release-files.mjs checksums <dir> | staging <dir> <percent>');
  process.exit(2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
