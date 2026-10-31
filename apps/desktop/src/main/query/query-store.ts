// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  HISTORY_ENTRY_MAX_LENGTH,
  HISTORY_PER_COLLECTION,
  HISTORY_TOTAL,
  HistoryEntrySchema,
  SAVED_PER_COLLECTION,
  SavedQuerySchema,
  type CollectionRef,
  type HistoryDeleteRequest,
  type HistoryEntry,
  type HistoryListResponse,
  type QueryText,
  type SavedListResponse,
  type SavedQuery,
  type SaveQueryRequest,
} from '@burrowly/shared';
import { quarantineFile, readJsonFile, writeJsonFileAtomic } from '../connections/json-file';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';

/** The largest `queries.json`; the oldest history goes first to stay under it. */
const DEFAULT_MAX_FILE_LENGTH = 8 * 1024 * 1024;

const QueriesFileSchema = z.object({
  version: z.literal(1),
  history: z.array(z.unknown()),
  saved: z.array(z.unknown()),
});

export interface QueryStoreOptions {
  /** `queries.json`: query texts may hold personal data, so it is readable by the user only. */
  file: string;
  logger: Logger;
  /** Whether a connection keeps history; false for a connection that no longer exists. */
  remembersHistory: (connectionId: string) => Promise<boolean>;
  now?: () => Date;
  newId?: () => string;
  maxFileLength?: number;
}

interface QueriesFile {
  history: HistoryEntry[];
  saved: SavedQuery[];
}

const sameCollection = (a: CollectionRef, b: CollectionRef): boolean =>
  a.connectionId === b.connectionId && a.database === b.database && a.collection === b.collection;

/** Schemas output keys in a fixed order, so equal queries give equal JSON. */
const sameQuery = (a: QueryText, b: QueryText): boolean => JSON.stringify(a) === JSON.stringify(b);

const refOf = ({ connectionId, database, collection }: CollectionRef): CollectionRef => ({
  connectionId,
  database,
  collection,
});

/**
 * Query history and saved queries of every connection, in one plain JSON
 * file. History is newest first: running a query again moves it to the top.
 * Like `ConnectionStore`, operations run one at a time. Never logs a query,
 * a name or a collection: only counts.
 */
export class QueryStore {
  private data: QueriesFile | undefined;
  /** Entries that failed validation, written back untouched so nothing is silently lost. */
  private invalid: { history: unknown[]; saved: unknown[] } = { history: [], saved: [] };
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly options: QueryStoreOptions) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
  }

  /**
   * Keeps a query that ran in its collection's history. Does nothing when
   * the connection does not remember history or the query is too long.
   */
  record(ref: CollectionRef, query: QueryText): Promise<void> {
    return this.serialised(async () => {
      if (JSON.stringify(query).length > HISTORY_ENTRY_MAX_LENGTH) return;
      if (!(await this.options.remembersHistory(ref.connectionId))) return;
      const data = await this.load();
      const entry = HistoryEntrySchema.parse({
        ...refOf(ref),
        id: this.newId(),
        ranAt: this.now().toISOString(),
        query,
      });
      let kept = 0;
      data.history = [
        entry,
        ...data.history.filter((other) => {
          if (!sameCollection(other, ref)) return true;
          if (sameQuery(other.query, query)) return false;
          return ++kept < HISTORY_PER_COLLECTION;
        }),
      ].slice(0, HISTORY_TOTAL);
      await this.persist(data);
    });
  }

  listHistory(ref: CollectionRef): Promise<HistoryListResponse> {
    return this.serialised(async () => ({
      entries: (await this.load()).history.filter((entry) => sameCollection(entry, ref)),
    }));
  }

  deleteHistory({ id, ...ref }: HistoryDeleteRequest): Promise<{ deleted: number }> {
    return this.serialised(async () => {
      const data = await this.load();
      const before = data.history.length;
      data.history = data.history.filter(
        (entry) => !sameCollection(entry, ref) || (id !== undefined && entry.id !== id),
      );
      const deleted = before - data.history.length;
      if (deleted > 0) {
        await this.persist(data);
        this.options.logger.info('queries.history_deleted', { count: deleted });
      }
      return { deleted };
    });
  }

  /** Forgets a connection's history: it was switched off, or the connection deleted. */
  clearConnectionHistory(connectionId: string): Promise<void> {
    return this.serialised(async () => {
      const data = await this.load();
      const before = data.history.length;
      data.history = data.history.filter((entry) => entry.connectionId !== connectionId);
      if (data.history.length !== before) await this.persist(data);
    });
  }

  listSaved(ref: CollectionRef): Promise<SavedListResponse> {
    return this.serialised(async () => ({
      queries: (await this.load()).saved
        .filter((query) => sameCollection(query, ref))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
  }

  /**
   * Saves a query under a name. With an id it updates that saved query;
   * without one, a saved query of the same name in the collection is replaced.
   */
  save({ id, name, query, ...ref }: SaveQueryRequest): Promise<SavedQuery> {
    return this.serialised(async () => {
      if (JSON.stringify(query).length > HISTORY_ENTRY_MAX_LENGTH) {
        throw new UserFacingError('INVALID_REQUEST', 'This query is too long to save.');
      }
      const data = await this.load();
      const mine = data.saved.filter((saved) => sameCollection(saved, ref));
      const trimmed = name.trim();
      const existing =
        id === undefined
          ? mine.find((saved) => saved.name === trimmed)
          : mine.find((saved) => saved.id === id);
      if (id !== undefined && !existing) {
        throw new UserFacingError('NOT_FOUND', 'This saved query no longer exists.');
      }
      if (!existing && mine.length >= SAVED_PER_COLLECTION) {
        throw new UserFacingError(
          'INVALID_REQUEST',
          `A collection can have at most ${SAVED_PER_COLLECTION} saved queries. Delete one first.`,
        );
      }
      const saved = SavedQuerySchema.parse({
        ...refOf(ref),
        id: existing?.id ?? this.newId(),
        name: trimmed,
        savedAt: this.now().toISOString(),
        query,
      });
      // Renaming onto another saved query's name replaces that one.
      data.saved = [
        ...data.saved.filter(
          (other) =>
            other.id !== saved.id && !(sameCollection(other, ref) && other.name === saved.name),
        ),
        saved,
      ];
      await this.persist(data);
      this.options.logger.info('queries.saved', { created: !existing });
      return saved;
    });
  }

  deleteSaved(id: string): Promise<{ deleted: boolean }> {
    return this.serialised(async () => {
      const data = await this.load();
      const before = data.saved.length;
      data.saved = data.saved.filter((saved) => saved.id !== id);
      if (data.saved.length === before) return { deleted: false };
      await this.persist(data);
      this.options.logger.info('queries.saved_deleted');
      return { deleted: true };
    });
  }

  /** Forgets everything kept for a deleted connection. */
  deleteConnection(connectionId: string): Promise<void> {
    return this.serialised(async () => {
      const data = await this.load();
      const history = data.history.filter((entry) => entry.connectionId !== connectionId);
      const saved = data.saved.filter((query) => query.connectionId !== connectionId);
      if (history.length === data.history.length && saved.length === data.saved.length) return;
      data.history = history;
      data.saved = saved;
      await this.persist(data);
      this.options.logger.info('queries.connection_deleted');
    });
  }

  private serialised<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<QueriesFile> {
    if (this.data) return this.data;
    const { file, logger } = this.options;
    this.data = { history: [], saved: [] };

    let raw: unknown;
    try {
      raw = await readJsonFile(file);
    } catch {
      raw = null;
    }
    if (raw === undefined) return this.data;

    const parsed = QueriesFileSchema.safeParse(raw);
    if (!parsed.success) {
      await quarantineFile(file, this.now());
      logger.error('queries.file_unreadable');
      return this.data;
    }
    for (const entry of parsed.data.history) {
      const valid = HistoryEntrySchema.safeParse(entry);
      if (valid.success) this.data.history.push(valid.data);
      else this.invalid.history.push(entry);
    }
    for (const entry of parsed.data.saved) {
      const valid = SavedQuerySchema.safeParse(entry);
      if (valid.success) this.data.saved.push(valid.data);
      else this.invalid.saved.push(entry);
    }
    const skipped = this.invalid.history.length + this.invalid.saved.length;
    if (skipped > 0) logger.warn('queries.invalid_entries_skipped', { count: skipped });
    return this.data;
  }

  /**
   * Writes the file, dropping the oldest history while it is too large.
   * Saved queries are never dropped: a save that cannot fit is refused.
   */
  private async persist(data: QueriesFile): Promise<void> {
    const max = this.options.maxFileLength ?? DEFAULT_MAX_FILE_LENGTH;
    const contents = () => ({
      version: 1,
      history: [...data.history, ...this.invalid.history],
      saved: [...data.saved, ...this.invalid.saved],
    });
    let length = JSON.stringify(contents()).length;
    while (length > max && data.history.length > 0) {
      const dropped = data.history.pop();
      length -= JSON.stringify(dropped).length + 1;
    }
    try {
      if (length > max) {
        throw new UserFacingError('INVALID_REQUEST', 'Saved queries are full. Delete some first.');
      }
      await writeJsonFileAtomic(this.options.file, contents());
    } catch (error: unknown) {
      // The change was made in memory only: read the file again next time.
      this.data = undefined;
      this.invalid = { history: [], saved: [] };
      throw error;
    }
  }
}
