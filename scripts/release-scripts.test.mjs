// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checksums, releaseFiles, withStaging } from './release-files.mjs';
import {
  homebrewCask,
  manifestFiles,
  parseSums,
  scoopManifest,
  wingetManifests,
  yamlString,
} from './store-manifests.mjs';

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kwerro-release-'));
  dirs.push(dir);
  return dir;
};

const VERSION = '1.2.0';
const NAMES = [
  'Kwerro-Studio-1.2.0-mac-universal.dmg',
  'Kwerro-Studio-1.2.0-win-x64-setup.exe',
  'Kwerro-Studio-1.2.0-win-arm64-setup.exe',
  'Kwerro-Studio-1.2.0-win-x64.zip',
  'Kwerro-Studio-1.2.0-win-arm64.zip',
];
const sums = new Map(NAMES.map((name, n) => [name, String(n).repeat(64).slice(0, 64)]));

describe('release files', () => {
  it('sums every file but the sums, their signature and update signatures', () => {
    const dir = folder();
    writeFileSync(join(dir, 'b.dmg'), 'b');
    writeFileSync(join(dir, 'a.zip'), 'a');
    writeFileSync(join(dir, 'a.zip.sig'), 'sig');
    writeFileSync(join(dir, 'SHA256SUMS'), 'old');
    writeFileSync(join(dir, 'SHA256SUMS.asc'), 'old');
    expect(releaseFiles(dir)).toEqual(['a.zip', 'b.dmg']);
    expect(checksums(dir)).toBe(
      'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb  a.zip\n' +
        '3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d  b.dmg\n',
    );
    expect([...parseSums(checksums(dir)).keys()]).toEqual(['a.zip', 'b.dmg']);
  });

  it('sets the staging percentage, replacing one there', () => {
    const yml = 'version: 1.2.0\npath: x.zip\nstagingPercentage: 10\n';
    expect(withStaging(yml, 25)).toBe('version: 1.2.0\npath: x.zip\nstagingPercentage: 25\n');
    expect(() => withStaging(yml, 101)).toThrow();
    expect(() => withStaging(yml, 2.5)).toThrow();
  });
});

describe('store manifests', () => {
  it('writes a cask for the universal disk image', () => {
    const cask = homebrewCask(VERSION, sums);
    expect(cask).toContain(`sha256 "${sums.get('Kwerro-Studio-1.2.0-mac-universal.dmg')}"`);
    expect(cask).toContain('Kwerro-Studio-#{version}-mac-universal.dmg');
    expect(cask).toContain('app "Kwerro Studio.app"');
    expect(cask).toContain('name "Kwerro Studio"');
    expect(cask).toContain('homepage "https://kwerro.com/"');
  });

  it('names the cask file after its token, as Homebrew requires', () => {
    const files = manifestFiles(VERSION, sums);
    const [path] = Object.keys(files).filter((name) => name.startsWith('homebrew/'));
    const token = /^cask "([^"]+)" do/.exec(files[path] ?? '')?.[1];
    expect(path).toBe(`homebrew/${token}.rb`);
  });

  it('writes a Scoop manifest for the portable zips', () => {
    const manifest = JSON.parse(scoopManifest(VERSION, sums));
    expect(manifest.architecture['64bit']).toEqual({
      url: 'https://github.com/Kwerro/kwerro-studio/releases/download/v1.2.0/Kwerro-Studio-1.2.0-win-x64.zip',
      hash: sums.get('Kwerro-Studio-1.2.0-win-x64.zip'),
    });
    expect(manifest.license).toBe('GPL-3.0-or-later');
    expect(manifest.checkver.url).toBe('https://kwerro.com/download');
    expect(
      new RegExp(manifest.checkver.regex).exec('Kwerro-Studio-1.2.0-win-x64-setup.exe')?.[1],
    ).toBe('1.2.0');
  });

  it("writes winget's three files for the installers, hashes in capitals", () => {
    const files = wingetManifests(VERSION, sums);
    expect(Object.keys(files)).toEqual([
      'Kwerro.KwerroStudio.yaml',
      'Kwerro.KwerroStudio.installer.yaml',
      'Kwerro.KwerroStudio.locale.en-US.yaml',
    ]);
    const installer = files['Kwerro.KwerroStudio.installer.yaml'];
    expect(installer).toContain(
      `InstallerSha256: ${sums.get('Kwerro-Studio-1.2.0-win-arm64-setup.exe').toUpperCase()}`,
    );
    expect(installer).toContain('InstallerType: nullsoft');
    expect(installer).toContain('Scope: user');
    const locale = files['Kwerro.KwerroStudio.locale.en-US.yaml'];
    expect(locale).toContain('PackageUrl: https://kwerro.com');
    expect(locale).toContain('Moniker: kwerro');
    expect(locale).toContain(
      'ReleaseNotesUrl: https://github.com/Kwerro/kwerro-studio/releases/tag/v1.2.0',
    );
  });

  it('quotes free text in the winget YAML, so a colon cannot break it', () => {
    const locale = wingetManifests(VERSION, sums)['Kwerro.KwerroStudio.locale.en-US.yaml'];
    for (const line of locale.split('\n')) {
      const value = /^\w+: (.*)$/.exec(line)?.[1];
      // A plain (unquoted) value must not contain ": ", which YAML reads as a new mapping.
      if (value && !value.startsWith('"')) expect(value).not.toMatch(/: |#/);
    }
    expect(yamlString('GUI for MongoDB: free')).toBe('"GUI for MongoDB: free"');
  });

  it('refuses to write a manifest for a file the sums do not list', () => {
    expect(() => homebrewCask(VERSION, new Map())).toThrow(/mac-universal\.dmg/);
  });
});
