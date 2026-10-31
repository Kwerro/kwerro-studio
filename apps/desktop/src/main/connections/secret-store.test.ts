// SPDX-License-Identifier: GPL-3.0-or-later

import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowWeakLinuxEncryption, SecretStore, secretStorageStatus } from './secret-store';
import { fakeSafeStorage, makeLogger, useTempDir } from './test-helpers';

const tempDir = useTempDir();

async function makeStore(safeStorage = fakeSafeStorage()) {
  const file = join(await tempDir(), 'secrets.json');
  const logger = makeLogger();
  const store = new SecretStore({ file, safeStorage, platform: 'darwin', logger });
  return { file, logger, store, safeStorage };
}

describe('secretStorageStatus', () => {
  it('reports secure, weak (Linux basic_text) and unavailable', () => {
    expect(secretStorageStatus(fakeSafeStorage(), 'darwin')).toBe('secure');
    expect(secretStorageStatus(fakeSafeStorage({ backend: 'basic_text' }), 'linux')).toBe('weak');
    expect(secretStorageStatus(fakeSafeStorage({ backend: 'basic_text' }), 'win32')).toBe('secure');
    expect(secretStorageStatus(fakeSafeStorage({ available: false }), 'linux')).toBe('unavailable');
  });
});

describe('allowWeakLinuxEncryption', () => {
  function storage(backend: string) {
    let plainText = false;
    return {
      ...fakeSafeStorage({ backend }),
      // As in Electron 45: no keyring means unavailable until the fallback is allowed.
      isEncryptionAvailable: () => backend !== 'basic_text' || plainText,
      setUsePlainTextEncryption: (value: boolean) => {
        plainText = value;
      },
    };
  }

  it('turns on the fixed-key fallback on Linux without a keyring, reported as weak', () => {
    const safeStorage = storage('basic_text');
    expect(secretStorageStatus(safeStorage, 'linux')).toBe('unavailable');
    expect(allowWeakLinuxEncryption(safeStorage, 'linux')).toBe(true);
    expect(secretStorageStatus(safeStorage, 'linux')).toBe('weak');
  });

  it('leaves a real keyring and other platforms alone', () => {
    expect(allowWeakLinuxEncryption(storage('gnome_libsecret'), 'linux')).toBe(false);
    expect(allowWeakLinuxEncryption(storage('basic_text'), 'darwin')).toBe(false);
    expect(allowWeakLinuxEncryption(fakeSafeStorage(), 'linux')).toBe(false);
  });
});

describe('SecretStore', () => {
  it('round-trips secrets and never writes them in plain text', async () => {
    const { file, store } = await makeStore();
    await store.set('a', { password: 'hunter2', sshPassword: 'tunnel-pw' });

    const content = await readFile(file, 'utf8');
    expect(content).not.toContain('hunter2');
    expect(content).not.toContain('tunnel-pw');
    expect(await store.get('a')).toEqual({ password: 'hunter2', sshPassword: 'tunnel-pw' });
    expect(await store.savedKinds('a')).toEqual(['password', 'sshPassword']);
  });

  it('persists across instances', async () => {
    const { file, store, safeStorage } = await makeStore();
    await store.set('a', { password: 'p' });
    const reopened = new SecretStore({
      file,
      safeStorage,
      platform: 'darwin',
      logger: makeLogger(),
    });
    expect(await reopened.get('a')).toEqual({ password: 'p' });
  });

  it('removes the entry when set to no secrets, and on delete', async () => {
    const { store } = await makeStore();
    await store.set('a', { password: 'p' });
    await store.set('b', { password: 'q' });
    await store.set('a', {});
    await store.delete('b');
    expect(await store.savedKinds('a')).toEqual([]);
    expect(await store.get('b')).toEqual({});
  });

  it('refuses to save secrets when encryption is unavailable', async () => {
    const { store } = await makeStore(fakeSafeStorage({ available: false }));
    await expect(store.set('a', { password: 'p' })).rejects.toMatchObject({
      code: 'SECRET_STORAGE_UNAVAILABLE',
    });
    await expect(store.set('a', {})).resolves.toBeUndefined();
  });

  it('returns no secrets, and logs nothing sensitive, when decryption fails', async () => {
    const { file, store, logger } = await makeStore();
    await store.set('a', { password: 'p' });
    const other = new SecretStore({
      file,
      safeStorage: {
        ...fakeSafeStorage(),
        decryptString: () => JSON.stringify({ password: 'p' }).slice(1),
      },
      platform: 'darwin',
      logger,
    });
    expect(await other.get('a')).toEqual({});
    expect(logger.warn).toHaveBeenCalledWith('secrets.decrypt_failed');
  });

  it('moves an unreadable file aside and starts empty', async () => {
    const { file, store, logger } = await makeStore();
    await writeFile(file, '{ not json');
    expect(await store.savedKinds('a')).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith('secrets.file_unreadable');
    const files = await readdir(join(file, '..'));
    expect(files.some((name) => name.startsWith('secrets.json.corrupt-'))).toBe(true);
  });
});
