// SPDX-License-Identifier: GPL-3.0-or-later

import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '@burrowly/shared';
import { makeLogger, useTempDir } from '../connections/test-helpers';
import { SettingsStore } from './settings-store';

const tempDir = useTempDir();

async function makeStore() {
  const dir = await tempDir();
  const file = join(dir, 'settings.json');
  const logger = makeLogger();
  const onChanged = vi.fn<(settings: Settings) => void>();
  const open = () =>
    new SettingsStore({ file, logger, onChanged, now: () => new Date('2026-11-09T00:00:00Z') });
  return { dir, file, logger, onChanged, store: open(), open };
}

describe('SettingsStore', () => {
  it('starts from the defaults without a file, and writes none until something changes', async () => {
    const { dir, store } = await makeStore();
    await expect(store.get()).resolves.toEqual(DEFAULT_SETTINGS);
    expect(await readdir(dir)).toEqual([]);
  });

  it('keeps a change on disk, readable by the user only, and tells who listens', async () => {
    const { file, store, open, onChanged } = await makeStore();
    const changed = await store.set({ theme: 'dark', updates: { enabled: true } });
    expect(changed).toEqual({ ...DEFAULT_SETTINGS, theme: 'dark', updates: { enabled: true } });
    expect(onChanged).toHaveBeenCalledWith(changed);
    await expect(open().get()).resolves.toEqual(changed);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('leaves what a change does not name as it was', async () => {
    const { store } = await makeStore();
    await store.set({ collectionOpenMode: 'script' });
    await expect(store.set({ crashes: { keep: false } })).resolves.toEqual({
      ...DEFAULT_SETTINGS,
      collectionOpenMode: 'script',
      crashes: { keep: false },
    });
  });

  it('changes one session setting without the other, and older files read as the defaults', async () => {
    const { store, file, open } = await makeStore();
    await writeFile(file, JSON.stringify({ version: 1, theme: 'dark' }));
    await expect(open().get()).resolves.toMatchObject({
      sessions: { keep: true, startup: 'picker' },
    });
    await expect(store.set({ sessions: { startup: 'last' } })).resolves.toMatchObject({
      sessions: { keep: true, startup: 'last' },
    });
    await expect(store.set({ sessions: { keep: false } })).resolves.toMatchObject({
      sessions: { keep: false, startup: 'last' },
    });
  });

  it('falls back to the default of each value that is not valid, keeping the others', async () => {
    const { file, open } = await makeStore();
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        theme: 'purple',
        collectionOpenMode: 'script',
        updates: 'yes',
        crashes: { keep: false },
        sessions: { keep: 'no', startup: 'last' },
      }),
    );
    await expect(open().get()).resolves.toEqual({
      ...DEFAULT_SETTINGS,
      collectionOpenMode: 'script',
      crashes: { keep: false },
      sessions: { keep: true, startup: 'last' },
    });
  });

  it('moves a file that is not JSON aside, keeping it, and uses the defaults', async () => {
    const { dir, file, logger, open } = await makeStore();
    await writeFile(file, '{ not json');
    await expect(open().get()).resolves.toEqual(DEFAULT_SETTINGS);
    const kept = (await readdir(dir)).find((name) => name.startsWith('settings.json.corrupt-'));
    expect(kept).toBeDefined();
    expect(await readFile(join(dir, kept!), 'utf8')).toBe('{ not json');
    expect(logger.error).toHaveBeenCalledWith('settings.file_unreadable');
  });

  it('logs which settings changed, never their values', async () => {
    const { store, logger } = await makeStore();
    await store.set({ theme: 'light', collectionOpenMode: 'script' });
    expect(logger.info).toHaveBeenCalledWith('settings.changed', {
      keys: ['collectionOpenMode', 'theme'],
    });
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toMatch(/light|script/);
  });

  it('runs changes one at a time, so none is lost', async () => {
    const { store, open } = await makeStore();
    await Promise.all([
      store.set({ theme: 'dark' }),
      store.set({ collectionOpenMode: 'script' }),
      store.set({ updates: { enabled: true } }),
    ]);
    await expect(open().get()).resolves.toMatchObject({
      theme: 'dark',
      collectionOpenMode: 'script',
      updates: { enabled: true },
    });
  });
});
