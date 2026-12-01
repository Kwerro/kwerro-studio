#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Stages the native modules the packaged app ships (see NATIVE_MODULES in
 * apps/desktop/electron.vite.config.ts), one copy per target architecture:
 *
 *   apps/desktop/native/<platform>-<arch>/node_modules/kerberos/
 *
 * electron-builder copies the matching folder into the app and unpacks the
 * `.node` file from the asar.
 *
 *   node scripts/native-modules.mjs stage [--platform <p>] [--arch <a>...] [--strict]
 *
 * Without `--arch`, every architecture electron-builder.yml builds for the
 * platform is staged (both halves of the universal macOS app, for example).
 *
 * kerberos uses Node-API, so one binary works with every Electron version and
 * needs no rebuild for Electron's ABI. Prebuilt binaries come from the
 * module's GitHub release and are checked against the SHA-256 hashes below.
 * Targets without a prebuild are compiled from the package's sources, which
 * needs a C++ toolchain. If that fails, the target ships without the module
 * and Kerberos reports itself unavailable there; `--strict` makes it an error.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const APP_DIR = join(ROOT, 'apps', 'desktop');
const STAGE_DIR = join(APP_DIR, 'native');
const CACHE_DIR = join(STAGE_DIR, '.cache');

const KERBEROS_VERSION = '7.0.0';

/** Prebuilt Node-API v9 binaries published with kerberos v7.0.0, by target. */
const KERBEROS_PREBUILDS = {
  // The darwin archive holds one universal (x86_64 + arm64) binary for both.
  'darwin-arm64': 'a5587d6744fae4daa3f569156866a5d9d62004a431c0cb79c46010f62219c18f',
  'darwin-x64': 'a5587d6744fae4daa3f569156866a5d9d62004a431c0cb79c46010f62219c18f',
  'linux-arm64': '3fc5d80d7085e601004107c910185c51d4a5d71733bbd58b43cf4e974096c2b0',
  'linux-x64': '97613f37eeb336f61c19763959dae6245657b11ff0f725a4c3d276ba6ebf135d',
  'win32-x64': '86ab38f3a3463fcf35ab458faa3ecd9fa510dfdc260c682869ca8327b6728515',
};

/** Architectures electron-builder.yml builds per platform. */
const PACKAGED_ARCHS = {
  darwin: ['x64', 'arm64'],
  win32: ['x64', 'arm64'],
  linux: [process.arch],
};

/** What kerberos needs at runtime; its dependencies are install-time only. */
const RUNTIME_FILES = ['package.json', 'LICENSE', 'lib'];

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, platform: process.platform, archs: [], strict: false };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--platform') options.platform = rest[(i += 1)];
    else if (arg === '--arch') options.archs.push(rest[(i += 1)]);
    else if (arg === '--strict') options.strict = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.archs.length === 0) options.archs = PACKAGED_ARCHS[options.platform] ?? [];
  return options;
}

/** The installed kerberos package, which supplies the JavaScript and sources. */
function installedKerberos() {
  const require = createRequire(join(APP_DIR, 'package.json'));
  const dir = dirname(require.resolve('kerberos/package.json'));
  const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  if (version !== KERBEROS_VERSION) {
    throw new Error(`kerberos ${version} is installed; this script pins ${KERBEROS_VERSION}.`);
  }
  return realpathSync(dir);
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Downloads a file, trying again after a network error or a server error (5xx):
 * CI runners sometimes fail to connect to github.com for a few seconds.
 */
async function fetchWithRetries(url, attempts = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      const error = new Error(`Downloading ${url} failed: HTTP ${response.status}`);
      if (response.status < 500 || attempt >= attempts) throw error;
      console.warn(`${error.message}; trying again (${attempt}/${attempts - 1}).`);
    } catch (error) {
      if (attempt >= attempts || /HTTP [1-4]\d\d/.test(String(error.message))) throw error;
      console.warn(
        `Downloading ${url} failed (${error.cause?.code ?? error.message}); trying again (${attempt}/${attempts - 1}).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000 * 2 ** (attempt - 1)));
  }
}

async function downloadPrebuild(target) {
  const expected = KERBEROS_PREBUILDS[target];
  const name = `kerberos-v${KERBEROS_VERSION}-napi-v9-${target}.tar.gz`;
  const cached = join(CACHE_DIR, name);
  if (existsSync(cached) && sha256(readFileSync(cached)) === expected) return cached;

  const url = `https://github.com/mongodb-js/kerberos/releases/download/v${KERBEROS_VERSION}/${name}`;
  const archive = await fetchWithRetries(url);
  const actual = sha256(archive);
  if (actual !== expected) {
    throw new Error(`Checksum mismatch for ${name}: expected ${expected}, got ${actual}.`);
  }
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(cached, archive);
  return cached;
}

/**
 * Extracts the regular files of a gzipped tar archive. Done here rather than
 * with `tar`, because on Windows runners Git's GNU tar reads `C:\…` as a
 * remote host.
 */
function extractTarGz(archive, outDir) {
  const tar = gunzipSync(archive);
  const text = (start, length) => tar.toString('utf8', start, start + length).replace(/\0.*$/s, '');
  for (let offset = 0; offset + 512 <= tar.length;) {
    const name = text(offset, 100);
    if (!name) break;
    const size = Number.parseInt(text(offset + 124, 12).trim() || '0', 8);
    const type = text(offset + 156, 1);
    const prefix = text(offset + 345, 155);
    const path = normalize(prefix ? `${prefix}/${name}` : name);
    if (isAbsolute(path) || path.split(/[\\/]/).includes('..')) {
      throw new Error(`Refusing to extract ${path} outside the target folder.`);
    }
    if (type === '0' || type === '') {
      const file = join(outDir, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, tar.subarray(offset + 512, offset + 512 + size));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
}

/** Builds the addon from the installed package's sources in a scratch copy. */
function buildFromSource(sourceDir, arch, outDir) {
  const nodeGyp = findNodeGyp();
  const { version } = JSON.parse(
    readFileSync(join(dirname(nodeGyp), '..', 'package.json'), 'utf8'),
  );
  console.log(`Building kerberos for ${process.platform}-${arch} with node-gyp ${version}.`);
  const work = mkdtempSync(join(tmpdir(), 'kwerro-kerberos-'));
  try {
    for (const entry of ['package.json', 'binding.gyp', 'src']) {
      cpSync(join(sourceDir, entry), join(work, entry), { recursive: true });
    }
    // binding.gyp finds node-addon-api's headers with `require`, from the scratch copy.
    const addonApi = dirname(
      createRequire(join(sourceDir, 'package.json')).resolve('node-addon-api/package.json'),
    );
    mkdirSync(join(work, 'node_modules'));
    symlinkSync(addonApi, join(work, 'node_modules', 'node-addon-api'), 'junction');
    execFileSync(process.execPath, [nodeGyp, 'rebuild', `--arch=${arch}`], {
      cwd: work,
      stdio: 'inherit',
    });
    mkdirSync(join(outDir, 'build', 'Release'), { recursive: true });
    cpSync(
      join(work, 'build', 'Release', 'kerberos.node'),
      join(outDir, 'build', 'Release', 'kerberos.node'),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** node-gyp as shipped with npm (or pnpm, which sets npm_config_node_gyp). */
/**
 * The node-gyp that electron-builder rebuilds native modules with (through
 * @electron/rebuild). It is newer than the one pnpm 9 and older npm bundle
 * (10.x), which do not recognise Visual Studio 2026 on current Windows
 * runners. Undefined if the chain cannot be resolved.
 */
function electronBuilderNodeGyp() {
  try {
    let from = join(APP_DIR, 'package.json');
    for (const pkg of ['electron-builder/package.json', 'app-builder-lib/package.json']) {
      from = createRequire(from).resolve(pkg);
    }
    // @electron/rebuild exports no package.json; its entry point resolves the same.
    from = createRequire(from).resolve('@electron/rebuild');
    return createRequire(from).resolve('node-gyp/bin/node-gyp.js');
  } catch {
    return undefined;
  }
}

function findNodeGyp() {
  const candidates = [
    electronBuilderNodeGyp(),
    process.env.npm_config_node_gyp,
    join(
      dirname(process.execPath),
      'node_modules',
      'npm',
      'node_modules',
      'node-gyp',
      'bin',
      'node-gyp.js',
    ),
    join(
      dirname(process.execPath),
      '..',
      'lib',
      'node_modules',
      'npm',
      'node_modules',
      'node-gyp',
      'bin',
      'node-gyp.js',
    ),
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found) return found;
  // Installs such as Homebrew's keep npm outside Node's own prefix.
  const globalRoot = execFileSync('npm', ['root', '-g'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  }).trim();
  const fromNpm = join(globalRoot, 'npm', 'node_modules', 'node-gyp', 'bin', 'node-gyp.js');
  if (!existsSync(fromNpm)) throw new Error('node-gyp was not found (it ships with npm).');
  return fromNpm;
}

async function stageKerberos(sourceDir, target) {
  const [platform, arch] = target.split('-');
  const outDir = join(STAGE_DIR, target, 'node_modules', 'kerberos');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  if (KERBEROS_PREBUILDS[target]) {
    extractTarGz(readFileSync(await downloadPrebuild(target)), outDir);
  } else if (platform === process.platform) {
    buildFromSource(sourceDir, arch, outDir);
  } else {
    throw new Error(`No prebuilt kerberos for ${target}; build on ${platform} instead.`);
  }
  if (!existsSync(join(outDir, 'build', 'Release', 'kerberos.node'))) {
    throw new Error(`The kerberos archive for ${target} holds no kerberos.node.`);
  }
  for (const entry of RUNTIME_FILES) {
    cpSync(join(sourceDir, entry), join(outDir, entry), { recursive: true });
  }
}

async function stage({ platform, archs, strict }) {
  const sourceDir = installedKerberos();
  for (const arch of archs) {
    const target = `${platform}-${arch}`;
    // Always create the folder electron-builder copies from, even if staging fails.
    mkdirSync(join(STAGE_DIR, target, 'node_modules'), { recursive: true });
    try {
      await stageKerberos(sourceDir, target);
      console.log(`Staged kerberos ${KERBEROS_VERSION} for ${target}.`);
    } catch (error) {
      rmSync(join(STAGE_DIR, target, 'node_modules', 'kerberos'), { recursive: true, force: true });
      if (strict) throw error;
      console.warn(
        `Warning: ${error instanceof Error ? error.message : String(error)}\n` +
          `The ${target} build will ship without Kerberos support.`,
      );
    }
  }
}

const options = parseArgs(process.argv.slice(2));
if (options.command !== 'stage') {
  console.error(
    'Usage: node scripts/native-modules.mjs stage [--platform <p>] [--arch <a>...] [--strict]',
  );
  process.exit(2);
}
await stage(options);
