// SPDX-License-Identifier: GPL-3.0-or-later

import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  emptyQuery,
  HISTORY_ENTRY_MAX_LENGTH,
  HISTORY_PER_COLLECTION,
  SAVED_PER_COLLECTION,
  type CollectionRef,
  type QueryText,
} from '@burrowly/shared';
import { makeLogger, useTempDir } from '../connections/test-helpers';
import { QueryStore } from './query-store';

const tempDir = useTempDir();

const connectionA = '11111111-1111-4111-8111-111111111111';
const connectionB = '22222222-2222-4222-8222-222222222222';
const users: CollectionRef = { connectionId: connectionA, database: 'app', collection: 'users' };
const orders: CollectionRef = { ...users, collection: 'orders' };
const elsewhere: CollectionRef = { ...users, connectionId: connectionB };

const script = (text: string): QueryText => ({ mode: 'script', script: text });
const fields = (filter: string): QueryText => ({
  mode: 'fields',
  query: { ...emptyQuery, filter },
});

async function makeStore(options: { remembers?: (id: string) => boolean; max?: number } = {}) {
  const dir = await tempDir();
  const file = join(dir, 'queries.json');
  const logger = makeLogger();
  let id = 0;
  let tick = 0;
  const open = () =>
    new QueryStore({
      file,
      logger,
      remembersHistory: (connectionId) =>
        Promise.resolve(options.remembers?.(connectionId) ?? true),
      now: () => new Date(Date.UTC(2026, 9, 31, 12, 0, 0, tick++)),
      newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`,
      ...(options.max !== undefined && { maxFileLength: options.max }),
    });
  return { dir, file, logger, store: open(), open };
}

const historyTexts = async (store: QueryStore, ref: CollectionRef) =>
  (await store.listHistory(ref)).entries.map(({ query }) =>
    query.mode === 'script' ? query.script : query.query.filter,
  );

describe('QueryStore history', () => {
  it('keeps runs newest first, per collection, across restarts', async () => {
    const { store, open } = await makeStore();
    await store.record(users, fields('{ a: 1 }'));
    await store.record(orders, script('db.orders.find({})'));
    await store.record(users, script('find({ b: 2 })'));

    expect(await historyTexts(open(), users)).toEqual(['find({ b: 2 })', '{ a: 1 }']);
    expect(await historyTexts(open(), orders)).toEqual(['db.orders.find({})']);
    expect(await historyTexts(open(), elsewhere)).toEqual([]);
  });

  it('moves a query run again to the top instead of keeping it twice', async () => {
    const { store } = await makeStore();
    await store.record(users, fields('{ a: 1 }'));
    await store.record(users, fields('{ b: 1 }'));
    await store.record(users, fields('{ a: 1 }'));

    const { entries } = await store.listHistory(users);
    expect(entries.map(({ query }) => query.mode === 'fields' && query.query.filter)).toEqual([
      '{ a: 1 }',
      '{ b: 1 }',
    ]);
    expect(entries[0]?.ranAt).toBe('2026-10-31T12:00:00.002Z');
  });

  it(`keeps the newest ${HISTORY_PER_COLLECTION} runs of a collection`, async () => {
    const { store } = await makeStore();
    for (let run = 0; run < HISTORY_PER_COLLECTION + 5; run++) {
      await store.record(users, fields(`{ run: ${run} }`));
    }
    await store.record(orders, fields('{}'));

    const texts = await historyTexts(store, users);
    expect(texts).toHaveLength(HISTORY_PER_COLLECTION);
    expect(texts[0]).toBe(`{ run: ${HISTORY_PER_COLLECTION + 4} }`);
    expect(texts.at(-1)).toBe('{ run: 5 }');
    expect(await historyTexts(store, orders)).toEqual(['{}']);
  });

  it('does not keep history for a connection that does not remember it', async () => {
    const { store } = await makeStore({ remembers: (id) => id !== connectionB });
    await store.record(elsewhere, fields('{ a: 1 }'));
    await store.record(users, fields('{ a: 1 }'));

    expect(await historyTexts(store, elsewhere)).toEqual([]);
    expect(await historyTexts(store, users)).toEqual(['{ a: 1 }']);
  });

  it('skips queries too long to keep', async () => {
    const { store } = await makeStore();
    await store.record(users, script(`find({ a: "${'x'.repeat(HISTORY_ENTRY_MAX_LENGTH)}" })`));
    expect(await historyTexts(store, users)).toEqual([]);
  });

  it('deletes one entry, or a collection’s whole history', async () => {
    const { store } = await makeStore();
    await store.record(users, fields('{ a: 1 }'));
    await store.record(users, fields('{ b: 1 }'));
    await store.record(orders, fields('{ c: 1 }'));
    const [newest] = (await store.listHistory(users)).entries;

    expect(await store.deleteHistory({ ...users, id: newest!.id })).toEqual({ deleted: 1 });
    expect(await historyTexts(store, users)).toEqual(['{ a: 1 }']);
    expect(await store.deleteHistory({ ...orders, id: newest!.id })).toEqual({ deleted: 0 });

    expect(await store.deleteHistory(users)).toEqual({ deleted: 1 });
    expect(await historyTexts(store, users)).toEqual([]);
    expect(await historyTexts(store, orders)).toEqual(['{ c: 1 }']);
  });

  it('clears one connection’s history only', async () => {
    const { store } = await makeStore();
    await store.record(users, fields('{ a: 1 }'));
    await store.record(elsewhere, fields('{ b: 1 }'));
    await store.save({ ...users, name: 'Kept', query: fields('{}') });

    await store.clearConnectionHistory(connectionA);
    expect(await historyTexts(store, users)).toEqual([]);
    expect(await historyTexts(store, elsewhere)).toEqual(['{ b: 1 }']);
    expect((await store.listSaved(users)).queries).toHaveLength(1);
  });

  it('drops the oldest history to keep the file small', async () => {
    const { store, file } = await makeStore({ max: 2_000 });
    for (let run = 0; run < 20; run++) await store.record(users, fields(`{ run: ${run} }`));

    const texts = await historyTexts(store, users);
    expect(texts.length).toBeLessThan(20);
    expect(texts[0]).toBe('{ run: 19 }');
    expect(JSON.stringify(JSON.parse(await readFile(file, 'utf8'))).length).toBeLessThanOrEqual(
      2_000,
    );
  });
});

describe('QueryStore saved queries', () => {
  it('saves, lists by name and deletes', async () => {
    const { store, open } = await makeStore();
    const second = await store.save({ ...users, name: ' Recent ', query: fields('{ b: 1 }') });
    await store.save({ ...users, name: 'Active', query: script('find({ a: 1 })') });
    await store.save({ ...orders, name: 'Elsewhere', query: fields('{}') });

    expect(second.name).toBe('Recent');
    const listed = await open().listSaved(users);
    expect(listed.queries.map(({ name }) => name)).toEqual(['Active', 'Recent']);

    expect(await store.deleteSaved(second.id)).toEqual({ deleted: true });
    expect(await store.deleteSaved(second.id)).toEqual({ deleted: false });
    expect((await store.listSaved(users)).queries.map(({ name }) => name)).toEqual(['Active']);
  });

  it('replaces a saved query of the same name, keeping its id', async () => {
    const { store } = await makeStore();
    const first = await store.save({ ...users, name: 'Mine', query: fields('{ a: 1 }') });
    const replaced = await store.save({ ...users, name: 'Mine', query: fields('{ b: 1 }') });

    expect(replaced.id).toBe(first.id);
    const { queries } = await store.listSaved(users);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.query).toEqual(fields('{ b: 1 }'));
  });

  it('renames by id, replacing another saved query of the new name', async () => {
    const { store } = await makeStore();
    const a = await store.save({ ...users, name: 'A', query: fields('{ a: 1 }') });
    await store.save({ ...users, name: 'B', query: fields('{ b: 1 }') });

    await store.save({ ...users, id: a.id, name: 'B', query: a.query });
    const { queries } = await store.listSaved(users);
    expect(queries.map(({ id, name }) => [id, name])).toEqual([[a.id, 'B']]);
  });

  it('saves a whole script, even one too long for history', async () => {
    const { store } = await makeStore();
    const long = script(`find({ a: "${'x'.repeat(HISTORY_ENTRY_MAX_LENGTH)}" })\nfind({})`);
    await store.save({ ...users, name: 'Long', query: long });
    expect((await store.listSaved(users)).queries[0]?.query).toEqual(long);
  });

  it('refuses to update a saved query that no longer exists', async () => {
    const { store } = await makeStore();
    await expect(
      store.save({
        ...users,
        id: '99999999-9999-4999-8999-999999999999',
        name: 'Gone',
        query: fields('{}'),
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it(`allows ${SAVED_PER_COLLECTION} saved queries per collection`, async () => {
    const { store } = await makeStore();
    for (let index = 0; index < SAVED_PER_COLLECTION; index++) {
      await store.save({ ...users, name: `Query ${index}`, query: fields('{}') });
    }
    await expect(
      store.save({ ...users, name: 'One more', query: fields('{}') }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    // Replacing one still works, and other collections are not affected.
    await store.save({ ...users, name: 'Query 0', query: fields('{ a: 1 }') });
    await store.save({ ...orders, name: 'One more', query: fields('{}') });
  });

  it('refuses a save that cannot fit, leaving the file as it was', async () => {
    const { store, open } = await makeStore({ max: 600 });
    await store.save({ ...users, name: 'Small', query: fields('{}') });
    await expect(
      store.save({ ...users, name: 'Big', query: fields(`{ a: "${'x'.repeat(600)}" }`) }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect((await store.listSaved(users)).queries.map(({ name }) => name)).toEqual(['Small']);
    expect((await open().listSaved(users)).queries.map(({ name }) => name)).toEqual(['Small']);
  });
});

describe('QueryStore file', () => {
  it('forgets everything of a deleted connection', async () => {
    const { store } = await makeStore();
    await store.record(users, fields('{ a: 1 }'));
    await store.save({ ...users, name: 'Mine', query: fields('{}') });
    await store.record(elsewhere, fields('{ b: 1 }'));

    await store.deleteConnection(connectionA);
    expect(await historyTexts(store, users)).toEqual([]);
    expect((await store.listSaved(users)).queries).toEqual([]);
    expect(await historyTexts(store, elsewhere)).toEqual(['{ b: 1 }']);
  });

  it.skipIf(process.platform === 'win32')('is readable by the user only', async () => {
    const { store, file } = await makeStore();
    await store.record(users, fields('{ a: 1 }'));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('keeps entries it cannot read, and logs only their count', async () => {
    const { store, file, logger, open } = await makeStore();
    await store.record(users, fields('{ a: 1 }'));
    const contents = JSON.parse(await readFile(file, 'utf8')) as { history: unknown[] };
    contents.history.push({ hand: 'edited' });
    await writeFile(file, JSON.stringify(contents));

    const reopened = open();
    await reopened.record(users, fields('{ b: 1 }'));
    expect(await historyTexts(reopened, users)).toEqual(['{ b: 1 }', '{ a: 1 }']);
    expect(await readFile(file, 'utf8')).toContain('"hand": "edited"');
    expect(logger.warn).toHaveBeenCalledWith('queries.invalid_entries_skipped', { count: 1 });
  });

  it('moves an unreadable file aside and starts empty', async () => {
    const { dir, file, logger, store } = await makeStore();
    await writeFile(file, '{ not json');

    expect(await historyTexts(store, users)).toEqual([]);
    expect((await readdir(dir)).some((name) => name.startsWith('queries.json.corrupt-'))).toBe(
      true,
    );
    expect(logger.error).toHaveBeenCalledWith('queries.file_unreadable');
  });

  it('never logs a query, a name or a collection', async () => {
    const { store, logger } = await makeStore();
    await store.record(users, fields('{ secret: "s3cr3t" }'));
    await store.save({ ...users, name: 'Private name', query: fields('{ secret: 1 }') });
    await store.deleteHistory(users);
    const logged = JSON.stringify([
      vi.mocked(logger.info).mock.calls,
      vi.mocked(logger.warn).mock.calls,
    ]);
    expect(logged).not.toMatch(/s3cr3t|secret|Private name|users/);
  });
});
