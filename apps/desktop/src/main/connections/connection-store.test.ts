// SPDX-License-Identifier: GPL-3.0-or-later

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultConnectionForm, type ConnectionDraft } from '@burrowly/shared';
import { ConnectionStore } from './connection-store';
import { SecretStore } from './secret-store';
import { fakeSafeStorage, makeLogger, useTempDir } from './test-helpers';

const tempDir = useTempDir();

const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];

function draft(overrides: Partial<ConnectionDraft> = {}): ConnectionDraft {
  return {
    name: 'Local',
    folder: '',
    color: 'none',
    readOnly: false,
    rememberHistory: true,
    editorMode: 'form',
    connection: { ...defaultConnectionForm(), auth: { mechanism: 'DEFAULT', username: 'alice' } },
    ...overrides,
  };
}

async function makeStore(options: { safeStorage?: ReturnType<typeof fakeSafeStorage> } = {}) {
  const dir = await tempDir();
  const logger = makeLogger();
  const nextIds = [...ids];
  let tick = 0;
  const open = () =>
    new ConnectionStore({
      file: join(dir, 'connections.json'),
      secrets: new SecretStore({
        file: join(dir, 'secrets.json'),
        safeStorage: options.safeStorage ?? fakeSafeStorage(),
        platform: 'darwin',
        logger,
      }),
      logger,
      now: () => new Date(Date.UTC(2026, 9, 30, 12, 0, tick++)),
      newId: () => nextIds.shift() ?? 'out-of-ids',
    });
  return { dir, logger, store: open(), open };
}

describe('ConnectionStore', () => {
  it('creates a connection, keeping the password out of connections.json', async () => {
    const { dir, store } = await makeStore();
    const saved = await store.save({ profile: draft(), secrets: { password: 'hunter2' } });

    expect(saved.profile.id).toBe(ids[0]);
    expect(saved.profile.createdAt).toBe('2026-10-30T12:00:00.000Z');
    expect(saved.savedSecrets.password).toBe(true);

    const profilesFile = await readFile(join(dir, 'connections.json'), 'utf8');
    const secretsFile = await readFile(join(dir, 'secrets.json'), 'utf8');
    expect(profilesFile).not.toContain('hunter2');
    expect(secretsFile).not.toContain('hunter2');
  });

  it('lists connections with secret flags and the storage status, after a restart', async () => {
    const { store, open } = await makeStore();
    await store.save({ profile: draft(), secrets: { password: 'p' } });
    await store.save({ profile: draft({ name: 'Other' }), secrets: {} });

    const listed = await open().list();
    expect(listed.secretStorage).toBe('secure');
    expect(listed.connections.map((c) => [c.profile.name, c.savedSecrets.password])).toEqual([
      ['Local', true],
      ['Other', false],
    ]);
  });

  it('updates in place, keeping createdAt and unchanged secrets', async () => {
    const { store } = await makeStore();
    const created = await store.save({ profile: draft(), secrets: { password: 'p' } });
    const updated = await store.save({
      profile: { ...draft({ name: 'Renamed' }), id: created.profile.id },
      secrets: {},
    });
    expect(updated.profile.createdAt).toBe(created.profile.createdAt);
    expect(updated.profile.updatedAt).not.toBe(created.profile.updatedAt);
    expect(await store.getWithSecrets(created.profile.id)).toMatchObject({
      profile: { name: 'Renamed' },
      secrets: { password: 'p' },
    });
  });

  it('drops secrets that no longer apply', async () => {
    const { store } = await makeStore();
    const created = await store.save({ profile: draft(), secrets: { password: 'p' } });
    const noAuth = draft({ connection: defaultConnectionForm() });
    const updated = await store.save({
      profile: { ...noAuth, id: created.profile.id },
      secrets: {},
    });
    expect(updated.savedSecrets.password).toBe(false);
  });

  it('rejects an update to a connection that does not exist', async () => {
    const { store } = await makeStore();
    await expect(
      store.save({ profile: { ...draft(), id: ids[1] }, secrets: {} }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('leaves the profile unsaved when secrets cannot be stored', async () => {
    const { store } = await makeStore({ safeStorage: fakeSafeStorage({ available: false }) });
    await expect(
      store.save({ profile: draft(), secrets: { password: 'p' } }),
    ).rejects.toMatchObject({ code: 'SECRET_STORAGE_UNAVAILABLE' });
    expect((await store.list()).connections).toEqual([]);
    // Without a password the connection can still be saved.
    await expect(store.save({ profile: draft(), secrets: {} })).resolves.toBeDefined();
  });

  it('pins an SSH host key once, persisting it across restarts', async () => {
    const { store, open } = await makeStore();
    const ssh = {
      host: 'bastion',
      port: 22,
      username: 'u',
      authMethod: 'agent' as const,
    };
    const { profile } = await store.save({ profile: draft({ ssh }), secrets: {} });
    const first = `SHA256:${'a'.repeat(43)}`;

    await store.pinHostKey(profile.id, first);
    await store.pinHostKey(profile.id, `SHA256:${'b'.repeat(43)}`);
    const [stored] = (await open().list()).connections;
    expect(stored?.profile.ssh?.hostKeyFingerprint).toBe(first);
  });

  it('deletes a connection and its secrets', async () => {
    const { store } = await makeStore();
    const created = await store.save({ profile: draft(), secrets: { password: 'p' } });
    expect(await store.delete(created.profile.id)).toEqual({ deleted: true });
    expect(await store.delete(created.profile.id)).toEqual({ deleted: false });
    expect(await store.getWithSecrets(created.profile.id)).toBeUndefined();
  });

  it('runs concurrent saves one at a time without losing any', async () => {
    const { open, store } = await makeStore();
    await Promise.all([
      store.save({ profile: draft({ name: 'A' }), secrets: {} }),
      store.save({ profile: draft({ name: 'B' }), secrets: {} }),
    ]);
    expect((await open().list()).connections.map((c) => c.profile.name).sort()).toEqual(['A', 'B']);
  });

  it('keeps invalid entries in the file instead of silently deleting them', async () => {
    const { dir, open, logger } = await makeStore();
    const file = join(dir, 'connections.json');
    await writeFile(file, JSON.stringify({ version: 1, profiles: [{ name: 'hand-edited' }] }));

    const store = open();
    await store.save({ profile: draft(), secrets: {} });
    expect(logger.warn).toHaveBeenCalledWith('connections.invalid_entries_skipped', { count: 1 });
    const written = JSON.parse(await readFile(file, 'utf8')) as { profiles: unknown[] };
    expect(written.profiles).toHaveLength(2);
    expect(written.profiles).toContainEqual({ name: 'hand-edited' });
  });
});
