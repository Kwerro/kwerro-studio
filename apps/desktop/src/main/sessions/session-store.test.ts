// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  SESSIONS_MAX,
  type Session,
  type SessionSnapshot,
  type SessionTab,
} from '@burrowly/shared';
import { makeLogger, useTempDir } from '../connections/test-helpers';
import { SessionStore } from './session-store';

const tempDir = useTempDir();

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SECRET_TEXT = 'marker-in-a-filter@example.com';

const tab = (connectionId = A, collection = 'orders'): SessionTab => ({
  kind: 'collection',
  connectionId,
  database: 'shop',
  collection,
  type: 'collection',
  editorMode: 'fields',
  draft: { filter: `{ email: "${SECRET_TEXT}" }`, projection: '', sort: '', skip: 0, limit: 0 },
  script: '',
  optionsOpen: false,
  section: 'documents',
  view: 'tree',
  jsonMode: 'relaxed',
  pageSize: 50,
  pipeline: { mode: 'builder', stages: [], raw: '', sampleInput: true },
});

const snapshotOf = (...tabs: SessionTab[]): SessionSnapshot => ({
  tabs,
  activeTab: tabs.length > 0 ? 0 : null,
});

async function makeStore(options: { keeps?: boolean } = {}) {
  const dir = join(await tempDir(), 'sessions');
  const logger = makeLogger();
  let ids = 0;
  let clock = Date.parse('2026-11-11T00:00:00Z');
  const keeps = vi.fn(() => Promise.resolve(options.keeps ?? true));
  const open = () =>
    new SessionStore({
      dir,
      logger,
      keeps,
      now: () => new Date((clock += 1000)),
      newId: () => `aaaaaaaa-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
    });
  return { dir, logger, keeps, store: open(), open };
}

const files = async (dir: string): Promise<string[]> => {
  try {
    return (await readdir(dir)).sort();
  } catch {
    return [];
  }
};

describe('SessionStore', () => {
  it('writes nothing for a new session until it has a tab', async () => {
    const { dir, store } = await makeStore();
    const { id, name } = await store.create();
    expect(name).toBe('Unnamed-1');
    await expect(store.save(id, snapshotOf())).resolves.toEqual({ updatedAt: null });
    expect(await files(dir)).toEqual([]);
    await expect(store.list()).resolves.toEqual({
      sessions: [],
      lastOpenedId: null,
      unreadable: 0,
    });
  });

  it('keeps a session in its own file named by id, readable by the user only', async () => {
    const { dir, store, open } = await makeStore();
    const { id } = await store.create();
    const snapshot = snapshotOf(tab(), tab(B, 'users'));
    const { updatedAt } = await store.save(id, snapshot);
    expect(updatedAt).not.toBeNull();
    expect(await files(dir)).toEqual([`${id}.json`]);
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, `${id}.json`))).mode & 0o777).toBe(0o600);
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
    }
    const reopened = open();
    await expect(reopened.list()).resolves.toEqual({
      sessions: [
        {
          id,
          name: 'Unnamed-1',
          updatedAt,
          openedAt: updatedAt,
          tabCount: 2,
          connections: [
            { connectionId: A, tabs: 1 },
            { connectionId: B, tabs: 1 },
          ],
        },
      ],
      lastOpenedId: id,
      unreadable: 0,
    });
    const { session } = await reopened.open(id);
    expect(session.snapshot).toEqual(snapshot);
  });

  it('lists the last session opened first', async () => {
    const { store } = await makeStore();
    const first = await store.create();
    await store.save(first.id, snapshotOf(tab()));
    const second = await store.create();
    expect(second.name).toBe('Unnamed-2');
    await store.save(second.id, snapshotOf(tab()));
    expect((await store.list()).lastOpenedId).toBe(second.id);
    await store.open(first.id);
    const list = await store.list();
    expect(list.lastOpenedId).toBe(first.id);
    expect(list.sessions.map((session) => session.name)).toEqual(['Unnamed-1', 'Unnamed-2']);
  });

  it('removes an unnamed session when its last tab closes, and frees its number', async () => {
    const { dir, store } = await makeStore();
    const { id } = await store.create();
    await store.save(id, snapshotOf(tab()));
    await expect(store.save(id, snapshotOf())).resolves.toEqual({ updatedAt: null });
    expect(await files(dir)).toEqual([]);
    // It can still be saved again: it is the session open.
    await store.save(id, snapshotOf(tab()));
    expect((await store.list()).sessions[0]?.name).toBe('Unnamed-1');
  });

  it('keeps a named session without tabs, even before its first tab', async () => {
    const { dir, store } = await makeStore();
    const { id } = await store.create();
    await store.setName(id, 'Reports');
    expect(await files(dir)).toEqual([`${id}.json`]);
    await store.save(id, snapshotOf());
    expect((await store.list()).sessions).toMatchObject([{ name: 'Reports', tabCount: 0 }]);
  });

  it('refuses a name another session has, ignoring case', async () => {
    const { store } = await makeStore();
    const first = await store.create();
    await store.setName(first.id, 'Reports');
    const second = await store.create();
    await store.save(second.id, snapshotOf(tab()));
    await expect(store.setName(second.id, ' REPORTS ')).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    await expect(store.setName(first.id, 'reports')).resolves.toEqual({ name: 'reports' });
  });

  it('refuses a session that does not exist', async () => {
    const { store } = await makeStore();
    await expect(store.save(A, snapshotOf(tab()))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(store.open(A)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(store.setName(A, 'x')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(store.delete(A)).resolves.toEqual({ deleted: false });
  });

  it('deletes a session and its file', async () => {
    const { dir, store } = await makeStore();
    const { id } = await store.create();
    await store.save(id, snapshotOf(tab()));
    await expect(store.delete(id)).resolves.toEqual({ deleted: true });
    expect(await files(dir)).toEqual([]);
    await expect(store.save(id, snapshotOf(tab()))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it(`refuses a session beyond ${SESSIONS_MAX}`, async () => {
    const { store } = await makeStore();
    for (let n = 0; n < SESSIONS_MAX; n += 1) {
      const { id } = await store.create();
      await store.save(id, snapshotOf(tab()));
    }
    await expect(store.create()).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('refuses a session too large to keep, leaving the file as it was', async () => {
    const { dir, store } = await makeStore();
    const { id } = await store.create();
    await store.save(id, snapshotOf(tab()));
    const before = await readFile(join(dir, `${id}.json`), 'utf8');
    const big = { ...tab(), script: 'x'.repeat(60_000) };
    const tabs = Array.from({ length: 80 }, () => big);
    await expect(store.save(id, { tabs, activeTab: 0 })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(await readFile(join(dir, `${id}.json`), 'utf8')).toBe(before);
  });

  it('moves a damaged file aside, keeping it, counts it and lists the rest', async () => {
    const { dir, store, open, logger } = await makeStore();
    const { id } = await store.create();
    await store.save(id, snapshotOf(tab()));
    const damaged = 'bbbbbbbb-0000-4000-8000-000000000001';
    await writeFile(join(dir, `${damaged}.json`), '{ "version": 1, "id": ');
    // A valid session in a file named for another id is not trusted either.
    const misnamed = 'bbbbbbbb-0000-4000-8000-000000000002';
    const valid = await readFile(join(dir, `${id}.json`), 'utf8');
    await writeFile(join(dir, `${misnamed}.json`), valid);
    await writeFile(join(dir, 'notes.txt'), 'not a session');
    const list = await open().list();
    expect(list.sessions.map((session) => session.id)).toEqual([id]);
    expect(list.unreadable).toBe(2);
    const names = await files(dir);
    expect(names.filter((name) => name.includes('.corrupt-'))).toHaveLength(2);
    expect(names).toContain('notes.txt');
    expect(logger.warn).toHaveBeenCalledWith('sessions.file_unreadable');
  });

  it('writes nothing when sessions are not kept, but still lists and deletes those kept before', async () => {
    const kept = await makeStore();
    const { id } = await kept.store.create();
    await kept.store.save(id, snapshotOf(tab()));
    kept.keeps.mockResolvedValue(false);
    const before = await readFile(join(kept.dir, `${id}.json`), 'utf8');
    await expect(kept.store.save(id, snapshotOf(tab(), tab()))).resolves.toEqual({
      updatedAt: null,
    });
    const other = await kept.store.create();
    await kept.store.save(other.id, snapshotOf(tab()));
    await kept.store.setName(other.id, 'Not written');
    expect(await readFile(join(kept.dir, `${id}.json`), 'utf8')).toBe(before);
    expect(await files(kept.dir)).toEqual([`${id}.json`]);
    await expect(kept.store.delete(id)).resolves.toEqual({ deleted: true });
    expect(await files(kept.dir)).toEqual([]);
  });

  it("removes a deleted connection's tabs from every session", async () => {
    const { store, open } = await makeStore();
    const mixed = await store.create();
    await store.save(mixed.id, { tabs: [tab(A), tab(B, 'users'), tab(A, 'items')], activeTab: 1 });
    const onlyB = await store.create();
    await store.save(onlyB.id, snapshotOf(tab(B)));
    const named = await store.create();
    await store.setName(named.id, 'Keep me');
    await store.save(named.id, snapshotOf(tab(B)));
    await expect(store.deleteConnection(B)).resolves.toEqual({ tabs: 3, sessions: 3 });
    const reopened = open();
    const list = await reopened.list();
    // The unnamed session left empty is gone; the named one stays, without tabs.
    expect(list.sessions.map((session) => [session.name, session.tabCount]).sort()).toEqual([
      ['Keep me', 0],
      ['Unnamed-1', 2],
    ]);
    const { session } = await reopened.open(mixed.id);
    expect(session.snapshot.tabs.map((t) => t.connectionId)).toEqual([A, A]);
    // The shown tab went: the one that took its place is shown.
    expect(session.snapshot.activeTab).toBe(1);
    await expect(reopened.deleteConnection(B)).resolves.toEqual({ tabs: 0, sessions: 0 });
  });

  it('never writes tabs of a connection that no longer exists', async () => {
    const dir = join(await tempDir(), 'sessions');
    const store = new SessionStore({
      dir,
      logger: makeLogger(),
      keeps: () => Promise.resolve(true),
      connectionIds: () => Promise.resolve(new Set([A])),
    });
    const { id } = await store.create();
    await store.save(id, { tabs: [tab(B), tab(A), tab(B, 'users')], activeTab: 1 });
    const { session } = await store.open(id);
    expect(session.snapshot).toEqual({ tabs: [tab(A)], activeTab: 0 });
    // Only tabs of deleted connections: nothing to keep, so an unnamed session is not written.
    const other = await store.create();
    await expect(store.save(other.id, snapshotOf(tab(B)))).resolves.toEqual({ updatedAt: null });
  });

  it('runs saves one at a time, so the last one wins', async () => {
    const { store, open } = await makeStore();
    const { id } = await store.create();
    await Promise.all([
      store.save(id, snapshotOf(tab())),
      store.save(id, snapshotOf(tab(), tab(B))),
      store.save(id, snapshotOf(tab(), tab(B), tab(A, 'items'))),
    ]);
    expect((await open().list()).sessions[0]?.tabCount).toBe(3);
  });

  it('never logs a name or a text', async () => {
    const { store, logger } = await makeStore();
    const { id } = await store.create();
    await store.save(id, snapshotOf(tab()));
    await store.setName(id, 'Secret project name');
    await store.deleteConnection(A);
    await store.delete(id);
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].map((fn) => vi.mocked(fn).mock.calls),
    );
    expect(logged).not.toContain(SECRET_TEXT);
    expect(logged).not.toContain('Secret project name');
    expect(logged).not.toContain(id);
  });

  it('reads a session written by an earlier run exactly as it was', async () => {
    const { dir, open } = await makeStore();
    const id = 'cccccccc-0000-4000-8000-000000000001';
    const session: Session = {
      version: 1,
      id,
      name: 'Written before',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-02T00:00:00.000Z',
      openedAt: '2026-11-03T00:00:00.000Z',
      snapshot: snapshotOf(tab()),
    };
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${id}.json`), JSON.stringify(session));
    const { session: read } = await open().open(id);
    expect({ ...read, openedAt: session.openedAt }).toEqual(session);
  });
});
