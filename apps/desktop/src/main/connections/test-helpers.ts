// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import type { Logger } from '../logger';
import type { SafeStorageLike } from './secret-store';

export function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

/** A reversible stand-in for `safeStorage`; hex-encoding keeps plaintext out of files. */
export function fakeSafeStorage(
  overrides: { available?: boolean; backend?: string } = {},
): SafeStorageLike {
  const marker = 'fake-encrypted:';
  return {
    isEncryptionAvailable: () => overrides.available ?? true,
    encryptString: (plain) => Buffer.from(marker + Buffer.from(plain).toString('hex')),
    decryptString: (encrypted) => {
      const text = encrypted.toString();
      if (!text.startsWith(marker)) throw new Error('cannot decrypt');
      return Buffer.from(text.slice(marker.length), 'hex').toString();
    },
    getSelectedStorageBackend: () => overrides.backend ?? 'gnome_libsecret',
  };
}

/** Creates a temporary directory removed after each test. */
export function useTempDir(): () => Promise<string> {
  const created: string[] = [];
  afterEach(async () => {
    await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });
  return async () => {
    const dir = await mkdtemp(join(tmpdir(), 'burrowly-test-'));
    created.push(dir);
    return dir;
  };
}
