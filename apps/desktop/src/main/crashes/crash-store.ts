// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  CRASHES_KEPT,
  CrashEntrySchema,
  type CrashDeleteRequest,
  type CrashEntry,
} from '@burrowly/shared';
import { quarantineFile, readJsonFile, writeJsonFileAtomic } from '../connections/json-file';
import type { Logger } from '../logger';

const CrashesFileSchema = z.object({ version: z.literal(1), crashes: z.array(z.unknown()) });

export interface CrashStoreOptions {
  /** `crashes.json` in the app's user data folder, readable by the user only. */
  file: string;
  logger: Logger;
  /** Whether the user keeps a list of crashes (Settings); checked at each crash. */
  keeps: () => Promise<boolean>;
  versions: CrashEntry['versions'];
  now?: () => Date;
  newId?: () => string;
}

/**
 * The crashes of this machine, newest first, at most CRASHES_KEPT. Nothing
 * here is ever sent: the user can send an entry themselves. Entries hold no
 * message, memory or document (see CrashEntrySchema). Logs say only that a
 * crash was kept, with its process and reason.
 */
export class CrashStore {
  private crashes: CrashEntry[] | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: CrashStoreOptions) {}

  /** Keeps a crash, if the user keeps them. */
  record(crash: Pick<CrashEntry, 'process' | 'reason' | 'exitCode' | 'error'>): Promise<void> {
    return this.serialised(async () => {
      if (!(await this.options.keeps())) return;
      const entry = CrashEntrySchema.parse({
        ...crash,
        id: (this.options.newId ?? randomUUID)(),
        at: (this.options.now ?? (() => new Date()))().toISOString(),
        versions: this.options.versions,
      });
      const crashes = [entry, ...(await this.load())].slice(0, CRASHES_KEPT);
      await this.persist(crashes);
      this.options.logger.warn('crashes.kept', { process: entry.process, reason: entry.reason });
    });
  }

  list(): Promise<{ crashes: CrashEntry[] }> {
    return this.serialised(async () => ({ crashes: await this.load() }));
  }

  delete(request: CrashDeleteRequest): Promise<{ deleted: number }> {
    return this.serialised(async () => {
      const crashes = await this.load();
      const kept = 'all' in request ? [] : crashes.filter((crash) => crash.id !== request.id);
      const deleted = crashes.length - kept.length;
      if (deleted > 0) {
        await this.persist(kept);
        this.options.logger.info('crashes.deleted', { count: deleted });
      }
      return { deleted };
    });
  }

  private serialised<R>(task: () => Promise<R>): Promise<R> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<CrashEntry[]> {
    if (this.crashes) return this.crashes;
    const { file, logger } = this.options;
    let raw: unknown;
    try {
      raw = await readJsonFile(file);
    } catch {
      await quarantineFile(file, (this.options.now ?? (() => new Date()))()).catch(() => undefined);
      logger.error('crashes.file_unreadable');
    }
    const parsed = raw === undefined ? undefined : CrashesFileSchema.safeParse(raw);
    this.crashes = (parsed?.success ? parsed.data.crashes : [])
      .map((entry) => CrashEntrySchema.safeParse(entry))
      .filter((result) => result.success)
      .map((result) => result.data);
    return this.crashes;
  }

  private async persist(crashes: CrashEntry[]): Promise<void> {
    await writeJsonFileAtomic(this.options.file, { version: 1, crashes });
    this.crashes = crashes;
  }
}
