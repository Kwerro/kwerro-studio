// SPDX-License-Identifier: GPL-3.0-or-later

import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CRASHES_KEPT } from '@burrowly/shared';
import { makeLogger, useTempDir } from '../connections/test-helpers';
import { CrashStore } from './crash-store';

const tempDir = useTempDir();
const versions = { app: '0.0.0', electron: '45.2.2', os: 'darwin 25.0.0', arch: 'arm64' };

async function makeStore(keeps = true) {
  const dir = await tempDir();
  const file = join(dir, 'crashes.json');
  const logger = makeLogger();
  let id = 0;
  let tick = 0;
  const open = () =>
    new CrashStore({
      file,
      logger,
      keeps: () => Promise.resolve(keeps),
      versions,
      newId: () => `00000000-0000-4000-8000-${String((id += 1)).padStart(12, '0')}`,
      now: () => new Date(Date.UTC(2026, 10, 10, 0, 0, (tick += 1))),
    });
  return { dir, file, logger, store: open(), open };
}

const crash = { process: 'renderer' as const, reason: 'crashed', exitCode: 11 };

describe('CrashStore', () => {
  it('keeps crashes newest first, with the versions, on disk', async () => {
    const { store, open } = await makeStore();
    await store.record(crash);
    await store.record({ ...crash, process: 'shell-host', reason: 'oom' });
    const { crashes } = await open().list();
    expect(crashes.map((entry) => entry.process)).toEqual(['shell-host', 'renderer']);
    expect(crashes[0]).toMatchObject({ reason: 'oom', versions, exitCode: 11 });
  });

  it('keeps nothing when the user turned the list off', async () => {
    const { dir, store } = await makeStore(false);
    await store.record(crash);
    await expect(store.list()).resolves.toEqual({ crashes: [] });
    expect(await readdir(dir)).toEqual([]);
  });

  it(`keeps at most ${CRASHES_KEPT}, dropping the oldest`, async () => {
    const { store } = await makeStore();
    for (let n = 0; n < CRASHES_KEPT + 3; n += 1) await store.record({ ...crash, exitCode: n });
    const { crashes } = await store.list();
    expect(crashes).toHaveLength(CRASHES_KEPT);
    expect(crashes[0]?.exitCode).toBe(CRASHES_KEPT + 2);
  });

  it('deletes one crash, or all of them', async () => {
    const { store } = await makeStore();
    await store.record(crash);
    await store.record(crash);
    const [first] = (await store.list()).crashes;
    await expect(store.delete({ id: first!.id })).resolves.toEqual({ deleted: 1 });
    await expect(store.delete({ all: true })).resolves.toEqual({ deleted: 1 });
    await expect(store.list()).resolves.toEqual({ crashes: [] });
  });

  it('drops entries that are not valid, and moves a damaged file aside', async () => {
    const { dir, file, open } = await makeStore();
    await writeFile(file, JSON.stringify({ version: 1, crashes: [{ process: 'renderer' }] }));
    await expect(open().list()).resolves.toEqual({ crashes: [] });
    await writeFile(file, 'not json');
    await expect(open().list()).resolves.toEqual({ crashes: [] });
    expect((await readdir(dir)).some((name) => name.startsWith('crashes.json.corrupt-'))).toBe(
      true,
    );
  });

  it('logs only the process and the reason', async () => {
    const { store, logger } = await makeStore();
    await store.record({ ...crash, error: { name: 'TypeError', frames: ['f (index.js:1:1)'] } });
    expect(logger.warn).toHaveBeenCalledWith('crashes.kept', {
      process: 'renderer',
      reason: 'crashed',
    });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toMatch(/TypeError|index\.js/);
  });
});
