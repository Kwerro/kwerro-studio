#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Writes the package manager manifests of a release from its SHA256SUMS: a
 * Homebrew cask, a Scoop manifest and winget's three files. They go into the
 * draft release; submitting them (to Kwerro's tap and bucket, and a pull
 * request to microsoft/winget-pkgs) is done by hand once a release is public.
 *
 *   node scripts/store-manifests.mjs <version> <SHA256SUMS> <out-dir>
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPOSITORY = 'https://github.com/Kwerro/kwerro-studio';
const WEBSITE = 'https://kwerro.com';
const DESCRIPTION = 'Free, open-source GUI for MongoDB';
const LONG_DESCRIPTION =
  'Kwerro Studio is a free, open-source desktop GUI for MongoDB: unlimited saved connections, ' +
  'sessions that restore your tabs, a stage-by-stage aggregation builder, a sandboxed ' +
  'mongosh-style shell, import and export, and dump and restore without the MongoDB tools.';
const WINGET_ID = 'Kwerro.KwerroStudio';

/** The SHA-256 of each file in a SHA256SUMS text, by name. */
export function parseSums(text) {
  const sums = new Map();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim());
    if (match) sums.set(match[2], match[1]);
  }
  return sums;
}

/** The address of a file of the release. */
export const download = (version, name) => `${REPOSITORY}/releases/download/v${version}/${name}`;

function need(sums, name) {
  const sum = sums.get(name);
  if (!sum) throw new Error(`SHA256SUMS lists no ${name}.`);
  return sum;
}

/** Homebrew cask (Ruby): the universal disk image. */
export function homebrewCask(version, sums) {
  const dmg = `Kwerro-Studio-${version}-mac-universal.dmg`;
  return `cask "kwerro-studio" do
  version "${version}"
  sha256 "${need(sums, dmg)}"

  url "${REPOSITORY}/releases/download/v#{version}/Kwerro-Studio-#{version}-mac-universal.dmg"
  name "Kwerro Studio"
  desc "${DESCRIPTION}"
  homepage "${WEBSITE}/"

  # The download page lists the newest release, pre-releases included.
  livecheck do
    url "https://kwerro.com/download"
    regex(/Kwerro[._-]Studio[._-]v?(\\d+(?:\\.\\d+)+)[._-]mac[._-]universal\\.dmg/i)
  end

  depends_on macos: :ventura

  app "Kwerro Studio.app"

  zap trash: [
    "~/Library/Application Support/Kwerro Studio",
    "~/Library/Preferences/com.kwerro.studio.plist",
    "~/Library/Saved Application State/com.kwerro.studio.savedState",
  ]
end
`;
}

/** Scoop manifest (JSON): the portable zips, which Scoop unpacks and keeps up to date itself. */
export function scoopManifest(version, sums) {
  const zip = (arch) => `Kwerro-Studio-${version}-win-${arch}.zip`;
  const manifest = {
    version,
    description: DESCRIPTION,
    homepage: WEBSITE,
    license: 'GPL-3.0-or-later',
    architecture: {
      '64bit': { url: download(version, zip('x64')), hash: need(sums, zip('x64')) },
      arm64: { url: download(version, zip('arm64')), hash: need(sums, zip('arm64')) },
    },
    shortcuts: [['Kwerro Studio.exe', 'Kwerro Studio']],
    // GitHub's latest-release check skips pre-releases; the download page lists the newest release.
    checkver: {
      url: `${WEBSITE}/download`,
      regex: 'Kwerro-Studio-([\\d.]+)-win-x64-setup\\.exe',
    },
    autoupdate: {
      architecture: {
        '64bit': { url: download('$version', 'Kwerro-Studio-$version-win-x64.zip') },
        arm64: { url: download('$version', 'Kwerro-Studio-$version-win-arm64.zip') },
      },
    },
  };
  return `${JSON.stringify(manifest, null, 4)}\n`; // Scoop buckets indent by 4
}

/** A YAML double-quoted string: free text may hold ": " or "#", which plain YAML scalars cannot. */
export const yamlString = (text) => JSON.stringify(text);

/** winget's version, installer and locale manifests (YAML, schema 1.28.0): the NSIS installers. */
export function wingetManifests(version, sums) {
  const setup = (arch) => `Kwerro-Studio-${version}-win-${arch}-setup.exe`;
  const header = (type) =>
    `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.1.28.0.schema.json\n`;
  const common = `PackageIdentifier: ${WINGET_ID}\nPackageVersion: ${version}\n`;
  // The NSIS installer installs for the current user when run silently (/S).
  return {
    [`${WINGET_ID}.yaml`]: `${header('version')}${common}DefaultLocale: en-US\nManifestType: version\nManifestVersion: 1.28.0\n`,
    [`${WINGET_ID}.installer.yaml`]: `${header('installer')}${common}InstallerType: nullsoft
Scope: user
InstallModes:
  - interactive
  - silent
InstallerSwitches:
  Silent: /S
  SilentWithProgress: /S
UpgradeBehavior: install
Installers:
${['x64', 'arm64']
  .map(
    (arch) => `  - Architecture: ${arch}
    InstallerUrl: ${download(version, setup(arch))}
    InstallerSha256: ${need(sums, setup(arch)).toUpperCase()}`,
  )
  .join('\n')}
ManifestType: installer
ManifestVersion: 1.28.0
`,
    [`${WINGET_ID}.locale.en-US.yaml`]: `${header('defaultLocale')}${common}PackageLocale: en-US
Publisher: Kwerro contributors
PublisherUrl: ${WEBSITE}
PublisherSupportUrl: ${REPOSITORY}/issues
PrivacyUrl: ${WEBSITE}/privacy
PackageName: Kwerro Studio
PackageUrl: ${WEBSITE}
License: GPL-3.0-or-later
LicenseUrl: ${REPOSITORY}/blob/main/LICENSE
ShortDescription: ${yamlString(DESCRIPTION)}
Description: ${yamlString(LONG_DESCRIPTION)}
Moniker: kwerro
ReleaseNotesUrl: ${REPOSITORY}/releases/tag/v${version}
Tags:
  - mongodb
  - database
  - gui
  - nosql
  - database-client
ManifestType: defaultLocale
ManifestVersion: 1.28.0
`,
  };
}

/** Every manifest file of a release, by its path in the manifests archive. */
export function manifestFiles(version, sums) {
  return {
    // Homebrew needs the file named after the cask token.
    'homebrew/kwerro-studio.rb': homebrewCask(version, sums),
    'scoop/kwerro-studio.json': scoopManifest(version, sums),
    ...Object.fromEntries(
      Object.entries(wingetManifests(version, sums)).map(([name, text]) => [
        `winget/${name}`,
        text,
      ]),
    ),
  };
}

function main([version, sumsFile, outDir]) {
  if (!version || !sumsFile || !outDir || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    console.error('Usage: store-manifests.mjs <version> <SHA256SUMS> <out-dir>');
    process.exit(2);
  }
  const sums = parseSums(readFileSync(sumsFile, 'utf8'));
  for (const [name, text] of Object.entries(manifestFiles(version, sums))) {
    const path = join(outDir, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
    console.log(`Wrote ${name}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
