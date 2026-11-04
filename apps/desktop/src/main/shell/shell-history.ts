// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  SHELL_HISTORY_ENTRY_MAX_LENGTH,
  SHELL_HISTORY_PER_DATABASE,
  SHELL_HISTORY_TOTAL,
  ShellHistoryEntrySchema,
  mayHoldPassword,
  type ShellHistoryDeleteRequest,
  type ShellHistoryEntry,
  type ShellHistoryListResponse,
  type ShellRef,
} from '@burrowly/shared';
import { quarantineFile, readJsonFile, writeJsonFileAtomic } from '../connections/json-file';
import type { Logger } from '../logger';

/** The largest file; the oldest history goes first to stay under it. */
const DEFAULT_MAX_FILE_LENGTH = 16 * 1024 * 1024;

const HistoryFileSchema = z.object({ version: z.literal(1), history: z.array(z.unknown()) });

export interface ShellHistoryOptions {
  /** The JSON file: inputs may hold personal data, so it is readable by the user only. */
  file: string;
  logger: Logger;
  /** Whether a connection keeps history ("Remember query history"); false for one that no longer exists. */
  remembersHistory: (connectionId: string) => Promise<boolean>;
  now?: () => Date;
  newId?: () => string;
  maxFileLength?: number;
}

const sameRef = (a: ShellRef, b: ShellRef): boolean =>
  a.connectionId === b.connectionId && a.database === b.database;

/** Whether an entry in the file, valid or not, has an input that may hold a password. */
function holdsPassword(entry: unknown): boolean {
  const code = (entry as { code?: unknown } | null)?.code;
  return typeof code === 'string' && mayHoldPassword(code);
}

/**
 * The inputs run in shells, per connection and database, in
 * `shell-history.json`. Newest first: running an input again moves it to the
 * top. Kept the way `TextStore` keeps query history (one operation at a
 * time, invalid entries written back untouched), but keyed by database
 * rather than collection, with larger limits, and with no saved inputs.
 * An input that may hold a password is never kept, and one found in the file
 * is removed from it. Never logs an input: only counts.
 */
export class ShellHistory {
  private history: ShellHistoryEntry[] | undefined;
  private invalid: unknown[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly options: ShellHistoryOptions) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
  }

  /** Keeps an input; does nothing when the connection does not remember history, it is too long, or it may hold a password. */
  record(ref: ShellRef, code: string): Promise<void> {
    return this.serialised(async () => {
      const text = code.trim();
      if (text.length === 0 || text.length > SHELL_HISTORY_ENTRY_MAX_LENGTH) return;
      if (mayHoldPassword(text)) return;
      if (!(await this.options.remembersHistory(ref.connectionId))) return;
      const history = await this.load();
      const entry = ShellHistoryEntrySchema.parse({
        connectionId: ref.connectionId,
        database: ref.database,
        id: this.newId(),
        ranAt: this.now().toISOString(),
        code: text,
      });
      let kept = 0;
      this.history = [
        entry,
        ...history.filter((other) => {
          if (!sameRef(other, ref)) return true;
          if (other.code === text) return false;
          return ++kept < SHELL_HISTORY_PER_DATABASE;
        }),
      ].slice(0, SHELL_HISTORY_TOTAL);
      await this.persist(this.history);
    });
  }

  list(ref: ShellRef): Promise<ShellHistoryListResponse> {
    return this.serialised(async () => ({
      entries: (await this.load()).filter((entry) => sameRef(entry, ref)),
    }));
  }

  delete({ id, ...ref }: ShellHistoryDeleteRequest): Promise<{ deleted: number }> {
    return this.serialised(async () => {
      const history = await this.load();
      const kept = history.filter(
        (entry) => !sameRef(entry, ref) || (id !== undefined && entry.id !== id),
      );
      const deleted = history.length - kept.length;
      if (deleted > 0) {
        this.history = kept;
        await this.persist(kept);
        this.options.logger.info('shell.history_deleted', { count: deleted });
      }
      return { deleted };
    });
  }

  /** Takes an input back out: main found it held a password its text did not show. */
  forget(ref: ShellRef, code: string): Promise<void> {
    return this.serialised(async () => {
      const text = code.trim();
      const history = await this.load();
      const kept = history.filter((entry) => !sameRef(entry, ref) || entry.code !== text);
      if (kept.length === history.length) return;
      this.history = kept;
      await this.persist(kept);
    });
  }

  /** Forgets a connection's inputs: its history was switched off, or it was deleted. */
  forgetConnection(connectionId: string): Promise<void> {
    return this.serialised(async () => {
      const history = await this.load();
      const kept = history.filter((entry) => entry.connectionId !== connectionId);
      if (kept.length === history.length) return;
      this.history = kept;
      await this.persist(kept);
    });
  }

  private serialised<R>(task: () => Promise<R>): Promise<R> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<ShellHistoryEntry[]> {
    if (this.history) return this.history;
    const { file, logger } = this.options;
    const history: ShellHistoryEntry[] = [];
    this.history = history;

    let raw: unknown;
    try {
      raw = await readJsonFile(file);
    } catch {
      raw = null;
    }
    if (raw === undefined) return history;

    const parsed = HistoryFileSchema.safeParse(raw);
    if (!parsed.success) {
      await quarantineFile(file, this.now());
      logger.error('shell.history_file_unreadable');
      return history;
    }
    let removed = 0;
    for (const entry of parsed.data.history) {
      if (holdsPassword(entry)) {
        removed += 1;
        continue;
      }
      const valid = ShellHistoryEntrySchema.safeParse(entry);
      if (valid.success) history.push(valid.data);
      else this.invalid.push(entry);
    }
    if (this.invalid.length > 0) {
      logger.warn('shell.history_invalid_entries_skipped', { count: this.invalid.length });
    }
    if (removed > 0) {
      // The list stays usable if the file cannot be written; the next load tries again.
      await this.persist(history).then(
        () => logger.info('shell.history_passwords_removed', { count: removed }),
        () => logger.warn('shell.history_passwords_not_removed', { count: removed }),
      );
    }
    return history;
  }

  /** Writes the file, dropping the oldest history while it is too large. */
  private async persist(history: ShellHistoryEntry[]): Promise<void> {
    const max = this.options.maxFileLength ?? DEFAULT_MAX_FILE_LENGTH;
    const contents = () => ({ version: 1, history: [...history, ...this.invalid] });
    let length = JSON.stringify(contents()).length;
    while (length > max && history.length > 0) {
      const dropped = history.pop();
      length -= JSON.stringify(dropped).length + 1;
    }
    try {
      await writeJsonFileAtomic(this.options.file, contents());
    } catch (error: unknown) {
      // The change was made in memory only: read the file again next time.
      this.history = undefined;
      this.invalid = [];
      throw error;
    }
  }
}
