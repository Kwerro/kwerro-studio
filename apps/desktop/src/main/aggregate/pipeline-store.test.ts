// SPDX-License-Identifier: GPL-3.0-or-later

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HISTORY_PER_COLLECTION,
  QUERY_TEXT_MAX_LENGTH,
  SAVED_PER_COLLECTION,
  type CollectionRef,
} from '@burrowly/shared';
import { makeLogger, useTempDir } from '../connections/test-helpers';
import { QueryStore } from '../query/query-store';
import { PipelineStore } from './pipeline-store';

const tempDir = useTempDir();

const connectionA = '11111111-1111-4111-8111-111111111111';
const connectionB = '22222222-2222-4222-8222-222222222222';
const users: CollectionRef = { connectionId: connectionA, database: 'app', collection: 'users' };
const orders: CollectionRef = { ...users, collection: 'orders' };
const elsewhere: CollectionRef = { ...users, connectionId: connectionB };

/** Raw text, a stage that is off commented out. */
const raw = (match: string) => `[\n  { $match: ${match} },\n  // { $limit: 5 },\n]`;

async function makeStore(options: { remembers?: (id: string) => boolean } = {}) {
  const dir = await tempDir();
  const file = join(dir, 'pipelines.json');
  const logger = makeLogger();
  let id = 0;
  let tick = 0;
  const open = () =>
    new PipelineStore({
      file,
      logger,
      remembersHistory: (connectionId) =>
        Promise.resolve(options.remembers?.(connectionId) ?? true),
      now: () => new Date(Date.UTC(2026, 10, 1, 12, 0, 0, tick++)),
      newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`,
    });
  return { dir, file, logger, store: open(), open };
}

const historyTexts = async (store: PipelineStore, ref: CollectionRef) =>
  (await store.listHistory(ref)).entries.map(({ pipeline }) => pipeline);

describe('PipelineStore history', () => {
  it('keeps raw text as written, newest first, per collection, across restarts', async () => {
    const { store, open, file } = await makeStore();
    await store.record(users, raw('{ a: 1 }'));
    await store.record(orders, raw('{ o: 1 }'));
    await store.record(users, raw('{ b: 2 }'));
    // Running one again moves it to the top.
    await store.record(users, raw('{ a: 1 }'));

    expect(await historyTexts(open(), users)).toEqual([raw('{ a: 1 }'), raw('{ b: 2 }')]);
    expect(await historyTexts(open(), orders)).toEqual([raw('{ o: 1 }')]);
    expect(await historyTexts(open(), elsewhere)).toEqual([]);
    const saved = JSON.parse(await readFile(file, 'utf8')) as { history: { pipeline: string }[] };
    expect(saved.history[0]?.pipeline).toContain('// { $limit: 5 },');
  });

  it('keeps the newest runs of a collection only', async () => {
    const { store } = await makeStore();
    for (let i = 0; i <= HISTORY_PER_COLLECTION; i++) await store.record(users, raw(`{ n: ${i} }`));
    const texts = await historyTexts(store, users);
    expect(texts).toHaveLength(HISTORY_PER_COLLECTION);
    expect(texts[0]).toBe(raw(`{ n: ${HISTORY_PER_COLLECTION} }`));
    expect(texts).not.toContain(raw('{ n: 0 }'));
  });

  it('keeps nothing for a connection that does not remember history, or a pipeline too long', async () => {
    const { store } = await makeStore({ remembers: (id) => id !== connectionB });
    await store.record(elsewhere, raw('{ a: 1 }'));
    await store.record(users, `[${' '.repeat(QUERY_TEXT_MAX_LENGTH)}]`);
    expect(await historyTexts(store, elsewhere)).toEqual([]);
    expect(await historyTexts(store, users)).toEqual([]);
  });

  it('deletes one run, or a collection’s whole history', async () => {
    const { store, logger } = await makeStore();
    await store.record(users, raw('{ a: 1 }'));
    await store.record(users, raw('{ b: 1 }'));
    await store.record(orders, raw('{ o: 1 }'));
    const [newest] = (await store.listHistory(users)).entries;
    await expect(store.deleteHistory({ ...users, id: newest?.id })).resolves.toEqual({
      deleted: 1,
    });
    expect(await historyTexts(store, users)).toEqual([raw('{ a: 1 }')]);
    await expect(store.deleteHistory(users)).resolves.toEqual({ deleted: 1 });
    expect(await historyTexts(store, orders)).toEqual([raw('{ o: 1 }')]);
    expect(logger.info).toHaveBeenCalledWith('pipelines.history_deleted', { count: 1 });
  });
});

describe('PipelineStore saved pipelines', () => {
  it('saves by name, replacing one of the same name, listed by name', async () => {
    const { store, open } = await makeStore();
    const first = await store.save({ ...users, name: ' totals ', pipeline: raw('{ a: 1 }') });
    expect(first).toMatchObject({ name: 'totals', pipeline: raw('{ a: 1 }') });
    await store.save({ ...users, name: 'by day', pipeline: raw('{ d: 1 }') });
    const replaced = await store.save({ ...users, name: 'totals', pipeline: raw('{ b: 2 }') });
    expect(replaced.id).toBe(first.id);

    const { pipelines } = await open().listSaved(users);
    expect(pipelines.map(({ name, pipeline }) => [name, pipeline])).toEqual([
      ['by day', raw('{ d: 1 }')],
      ['totals', raw('{ b: 2 }')],
    ]);
    expect((await store.listSaved(orders)).pipelines).toEqual([]);
  });

  it('refuses a missing id, and more than the saved limit, by what it keeps', async () => {
    const { store } = await makeStore();
    await expect(
      store.save({
        ...users,
        id: '99999999-9999-4999-8999-999999999999',
        name: 'x',
        pipeline: raw('{}'),
      }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'This saved pipeline no longer exists.',
    });
    for (let i = 0; i < SAVED_PER_COLLECTION; i++) {
      await store.save({ ...users, name: `p${i}`, pipeline: raw('{}') });
    }
    await expect(store.save({ ...users, name: 'one more', pipeline: raw('{}') })).rejects.toThrow(
      `A collection can have at most ${SAVED_PER_COLLECTION} saved pipelines. Delete one first.`,
    );
  });

  it('deletes a saved pipeline, and everything of a deleted connection', async () => {
    const { store } = await makeStore();
    const saved = await store.save({ ...users, name: 'a', pipeline: raw('{}') });
    await store.save({ ...elsewhere, name: 'b', pipeline: raw('{}') });
    await store.record(elsewhere, raw('{}'));
    await expect(store.deleteSaved(saved.id)).resolves.toEqual({ deleted: true });
    await expect(store.deleteSaved(saved.id)).resolves.toEqual({ deleted: false });

    await store.deleteConnection(connectionB);
    expect((await store.listSaved(elsewhere)).pipelines).toEqual([]);
    expect(await historyTexts(store, elsewhere)).toEqual([]);
  });
});

describe('pipelines.json', () => {
  it('is kept apart from queries.json, which stays as an older Burrowly reads it', async () => {
    const { dir, store } = await makeStore();
    const queriesFile = join(dir, 'queries.json');
    const queries = new QueryStore({
      file: queriesFile,
      logger: makeLogger(),
      remembersHistory: () => Promise.resolve(true),
    });
    await queries.record(users, { mode: 'script', script: 'find({})' });
    const before = await readFile(queriesFile, 'utf8');
    await store.record(users, raw('{ a: 1 }'));
    await store.save({ ...users, name: 'a', pipeline: raw('{}') });
    expect(await readFile(queriesFile, 'utf8')).toBe(before);
    expect((await queries.listHistory(users)).entries).toHaveLength(1);
  });

  it('keeps entries it cannot read, and never logs a pipeline or a name', async () => {
    const { file, open, logger } = await makeStore();
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        history: [{ ...users, id: 'not-a-uuid', ranAt: 'never', pipeline: 'secret' }],
        saved: [],
      }),
    );
    const store = open();
    await store.record(users, raw('{ secret: 1 }'));
    await store.save({ ...users, name: 'secret name', pipeline: raw('{ secret: 2 }') });
    const written = JSON.parse(await readFile(file, 'utf8')) as { history: unknown[] };
    expect(written.history).toHaveLength(2);
    expect(logger.warn).toHaveBeenCalledWith('pipelines.invalid_entries_skipped', { count: 1 });
    const logged = JSON.stringify([
      ...Object.values(logger).flatMap((fn: { mock: { calls: unknown[] } }) => fn.mock.calls),
    ]);
    expect(logged).not.toContain('secret');
  });
});
