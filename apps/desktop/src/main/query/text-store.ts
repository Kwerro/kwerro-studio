// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  HISTORY_PER_COLLECTION,
  HISTORY_TOTAL,
  SAVED_PER_COLLECTION,
  type CollectionRef,
  type HistoryDeleteRequest,
} from '@burrowly/shared';
import { quarantineFile, readJsonFile, writeJsonFileAtomic } from '../connections/json-file';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';

/** The largest file; the oldest history goes first to stay under it. */
const DEFAULT_MAX_FILE_LENGTH = 8 * 1024 * 1024;

const TextsFileSchema = z.object({
  version: z.literal(1),
  history: z.array(z.unknown()),
  saved: z.array(z.unknown()),
});

export interface TextStoreOptions {
  /** The JSON file: texts may hold personal data, so it is readable by the user only. */
  file: string;
  logger: Logger;
  /** Whether a connection keeps history; false for a connection that no longer exists. */
  remembersHistory: (connectionId: string) => Promise<boolean>;
  now?: () => Date;
  newId?: () => string;
  maxFileLength?: number;
}

export interface HistoryItem extends CollectionRef {
  id: string;
  ranAt: string;
}

export interface SavedItem extends CollectionRef {
  id: string;
  name: string;
  savedAt: string;
}

/** What a store keeps: queries in `queries.json`, pipelines in `pipelines.json`. */
export interface TextKind<H extends HistoryItem, S extends SavedItem> {
  /** The field holding the text of an entry, such as `query`. */
  field: string;
  historySchema: z.ZodType<H>;
  savedSchema: z.ZodType<S>;
  /** Texts longer than this, in characters of JSON, run but are not kept in history. */
  historyEntryMaxLength: number;
  /** Log events start with it, such as `queries.saved`. */
  logPrefix: string;
  /** As messages name a saved text: `saved query` and `saved queries`. */
  savedNoun: { one: string; many: string };
}

interface TextsFile<H, S> {
  history: H[];
  saved: S[];
}

const sameCollection = (a: CollectionRef, b: CollectionRef): boolean =>
  a.connectionId === b.connectionId && a.database === b.database && a.collection === b.collection;

const refOf = ({ connectionId, database, collection }: CollectionRef): CollectionRef => ({
  connectionId,
  database,
  collection,
});

/**
 * History and saved texts of every connection, in one plain JSON file.
 * History is newest first: running a text again moves it to the top. Like
 * `ConnectionStore`, operations run one at a time. Never logs a text, a
 * name or a collection: only counts.
 */
export class TextStore<T, H extends HistoryItem, S extends SavedItem> {
  private data: TextsFile<H, S> | undefined;
  /** Entries that failed validation, written back untouched so nothing is silently lost. */
  private invalid: TextsFile<unknown, unknown> = { history: [], saved: [] };
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(
    private readonly options: TextStoreOptions,
    private readonly kind: TextKind<H, S>,
  ) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
  }

  /** Schemas output keys in a fixed order, so equal texts give equal JSON. */
  private textOf(entry: H | S): string {
    return JSON.stringify((entry as unknown as Record<string, unknown>)[this.kind.field]);
  }

  /**
   * Keeps a text that ran in its collection's history. Does nothing when
   * the connection does not remember history or the text is too long.
   */
  record(ref: CollectionRef, text: T): Promise<void> {
    return this.serialised(async () => {
      const json = JSON.stringify(text);
      if (json.length > this.kind.historyEntryMaxLength) return;
      if (!(await this.options.remembersHistory(ref.connectionId))) return;
      const data = await this.load();
      const entry = this.kind.historySchema.parse({
        ...refOf(ref),
        id: this.newId(),
        ranAt: this.now().toISOString(),
        [this.kind.field]: text,
      });
      let kept = 0;
      data.history = [
        entry,
        ...data.history.filter((other) => {
          if (!sameCollection(other, ref)) return true;
          if (this.textOf(other) === this.textOf(entry)) return false;
          return ++kept < HISTORY_PER_COLLECTION;
        }),
      ].slice(0, HISTORY_TOTAL);
      await this.persist(data);
    });
  }

  listHistory(ref: CollectionRef): Promise<H[]> {
    return this.serialised(async () =>
      (await this.load()).history.filter((entry) => sameCollection(entry, ref)),
    );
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
        this.options.logger.info(`${this.kind.logPrefix}.history_deleted`, { count: deleted });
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

  listSaved(ref: CollectionRef): Promise<S[]> {
    return this.serialised(async () =>
      (await this.load()).saved
        .filter((saved) => sameCollection(saved, ref))
        .sort((a, b) => a.name.localeCompare(b.name)),
    );
  }

  /**
   * Saves a text under a name. With an id it updates that saved text;
   * without one, a saved text of the same name in the collection is replaced.
   */
  save(
    { id, name, ...ref }: CollectionRef & { id?: string | undefined; name: string },
    text: T,
  ): Promise<S> {
    return this.serialised(async () => {
      const { savedNoun } = this.kind;
      const data = await this.load();
      const mine = data.saved.filter((saved) => sameCollection(saved, ref));
      const trimmed = name.trim();
      const existing =
        id === undefined
          ? mine.find((saved) => saved.name === trimmed)
          : mine.find((saved) => saved.id === id);
      if (id !== undefined && !existing) {
        throw new UserFacingError('NOT_FOUND', `This ${savedNoun.one} no longer exists.`);
      }
      if (!existing && mine.length >= SAVED_PER_COLLECTION) {
        throw new UserFacingError(
          'INVALID_REQUEST',
          `A collection can have at most ${SAVED_PER_COLLECTION} ${savedNoun.many}. Delete one first.`,
        );
      }
      const saved = this.kind.savedSchema.parse({
        ...refOf(ref),
        id: existing?.id ?? this.newId(),
        name: trimmed,
        savedAt: this.now().toISOString(),
        [this.kind.field]: text,
      });
      // Renaming onto another saved text's name replaces that one.
      data.saved = [
        ...data.saved.filter(
          (other) =>
            other.id !== saved.id && !(sameCollection(other, ref) && other.name === saved.name),
        ),
        saved,
      ];
      await this.persist(data);
      this.options.logger.info(`${this.kind.logPrefix}.saved`, { created: !existing });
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
      this.options.logger.info(`${this.kind.logPrefix}.saved_deleted`);
      return { deleted: true };
    });
  }

  /** Forgets everything kept for a deleted connection. */
  deleteConnection(connectionId: string): Promise<void> {
    return this.serialised(async () => {
      const data = await this.load();
      const history = data.history.filter((entry) => entry.connectionId !== connectionId);
      const saved = data.saved.filter((entry) => entry.connectionId !== connectionId);
      if (history.length === data.history.length && saved.length === data.saved.length) return;
      data.history = history;
      data.saved = saved;
      await this.persist(data);
      this.options.logger.info(`${this.kind.logPrefix}.connection_deleted`);
    });
  }

  private serialised<R>(task: () => Promise<R>): Promise<R> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<TextsFile<H, S>> {
    if (this.data) return this.data;
    const { file, logger } = this.options;
    const { logPrefix, historySchema, savedSchema } = this.kind;
    this.data = { history: [], saved: [] };

    let raw: unknown;
    try {
      raw = await readJsonFile(file);
    } catch {
      raw = null;
    }
    if (raw === undefined) return this.data;

    const parsed = TextsFileSchema.safeParse(raw);
    if (!parsed.success) {
      await quarantineFile(file, this.now());
      logger.error(`${logPrefix}.file_unreadable`);
      return this.data;
    }
    for (const entry of parsed.data.history) {
      const valid = historySchema.safeParse(entry);
      if (valid.success) this.data.history.push(valid.data);
      else this.invalid.history.push(entry);
    }
    for (const entry of parsed.data.saved) {
      const valid = savedSchema.safeParse(entry);
      if (valid.success) this.data.saved.push(valid.data);
      else this.invalid.saved.push(entry);
    }
    const skipped = this.invalid.history.length + this.invalid.saved.length;
    if (skipped > 0) logger.warn(`${logPrefix}.invalid_entries_skipped`, { count: skipped });
    return this.data;
  }

  /**
   * Writes the file, dropping the oldest history while it is too large.
   * Saved texts are never dropped: a save that cannot fit is refused.
   */
  private async persist(data: TextsFile<H, S>): Promise<void> {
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
        const many = this.kind.savedNoun.many;
        throw new UserFacingError(
          'INVALID_REQUEST',
          `${many.charAt(0).toUpperCase()}${many.slice(1)} are full. Delete some first.`,
        );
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
