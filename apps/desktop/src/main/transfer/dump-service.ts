// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdir, rename, rm, stat } from 'node:fs/promises';
import type { Db } from 'mongodb';
import { BatchPacker, checkDumpDirectoryNames, decodeBsonDocument } from '@burrowly/core';
import {
  DumpTaskSummarySchema,
  FILE_FAULT,
  SYSTEM_COLLECTION_PREFIX,
  SYSTEM_DATABASES,
  type DumpRequest,
  type DumpResponse,
  type DumpTaskInput,
  type JobReport,
} from '@burrowly/shared';
import { PRESERVE_TYPES } from '../browse/browse-service';
import type { ReadOperations } from '../browse/read-operations';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import {
  DataHostError,
  DataHostProcess,
  type DataChild,
  type DataHostOutcome,
} from './data-host-process';
import { dumpMetadataEntry, planDump, readListing, type DumpPlan } from './dump-plan';
import { EMPTY_JOB_REPORT, type JobControl, type JobRunner } from './job-runner';

/*
 * Dumps a database or a collection to files mongorestore can read. Main reads
 * through the driver, as raw bytes; a data host lays the files out. Nothing
 * is written at the final path until the dump is whole: it grows as
 * `.partial`, is renamed at the end, and is removed on failure or cancel.
 * Reads only, so read-only connections may dump. Logs hold codes and counts.
 */

/** Dumps running at once; more are refused until one finishes. */
const MAX_RUNNING = 2;
const BATCH_SIZE = 1_000;
/** The disk may still hold a file a killed host had open, for a moment, on Windows. */
const REMOVE_RETRIES = 3;

export interface DumpServiceOptions {
  operations: Pick<ReadOperations, 'run' | 'cancel'>;
  jobs: Pick<JobRunner, 'start'>;
  /** Shows the native Save dialog; null when cancelled. */
  chooseTarget: (request: DumpRequest) => Promise<string | null>;
  /** Starts the data host that writes the files. */
  fork: () => DataChild;
  /** Written into the dump, as mongodump writes its own. */
  toolVersion: string;
  logger: Logger;
}

function assertDumpable({ database, collection }: DumpRequest): void {
  if (SYSTEM_DATABASES.includes(database)) {
    throw new UserFacingError('INVALID_REQUEST', 'System databases cannot be dumped.');
  }
  if (collection?.startsWith(SYSTEM_COLLECTION_PREFIX)) {
    throw new UserFacingError('INVALID_REQUEST', 'System collections cannot be dumped.');
  }
}

/** A folder form needs a file per name, and some names cannot have one. */
function assertDirectoryNames({ listings, sections }: DumpPlan): void {
  const names = [...new Set([...listings.map(({ name }) => name), ...sections])];
  if (checkDumpDirectoryNames(names).length > 0) {
    throw new UserFacingError(
      'INVALID_REQUEST',
      'Some collection names are too long for a file, or differ only by case. Dump to an archive instead.',
    );
  }
}

/** The folder a dump creates must be new: a dump never writes over or removes what it did not make. */
async function assertNewFolder(path: string): Promise<void> {
  const exists = await stat(path).then(
    () => true,
    () => false,
  );
  if (exists) {
    throw new UserFacingError('INVALID_REQUEST', 'That folder already exists. Choose a new name.');
  }
}

async function createPartialFolder(partial: string): Promise<void> {
  try {
    await mkdir(partial, { mode: 0o700 });
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
    if (code === 'EEXIST') {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'An unfinished dump is already at that place. Remove it, or choose another name.',
      );
    }
    throw new UserFacingError('INTERNAL', `The folder could not be created (${code}).`);
  }
}

/** What a host's fault means to the user. It holds a code, never file contents. */
function dumpFailure(ended: Exclude<DataHostOutcome<unknown>, { kind: 'done' }>): UserFacingError {
  if (ended.kind === 'ended') {
    return new UserFacingError('INTERNAL', 'The dump stopped unexpectedly. No files were kept.');
  }
  const { code } = ended;
  if (code.startsWith(FILE_FAULT)) {
    const reason = code.slice(FILE_FAULT.length);
    return new UserFacingError('INTERNAL', `The dump could not be written (${reason}).`);
  }
  return new UserFacingError('INTERNAL', `The dump failed (${code}).`);
}

async function listed(db: Db): Promise<NonNullable<ReturnType<typeof readListing>>[]> {
  const entries = (await db
    .listCollections({}, { raw: true })
    .toArray()) as unknown as Uint8Array[];
  return entries.flatMap((bytes) => readListing(decodeBsonDocument(bytes)) ?? []);
}

async function indexesOf(db: Db, name: string) {
  const entries = (await db
    .collection(name)
    .listIndexes({ raw: true })
    .toArray()) as unknown as Uint8Array[];
  return entries.map((bytes) => decodeBsonDocument(bytes));
}

/** The documents' size, to show how far a dump is; undefined when the server will not say. */
async function dataSize(db: Db, sections: readonly string[]): Promise<number | undefined> {
  try {
    let total = 0;
    for (const name of sections) {
      const stats = await db.command({ collStats: name });
      total += Number(stats.size ?? 0);
    }
    return total;
  } catch {
    return undefined;
  }
}

export class DumpService {
  private running = 0;

  constructor(private readonly options: DumpServiceOptions) {}

  /** Asks where to write, and starts the job. What goes wrong after that is in its report. */
  async start(request: DumpRequest): Promise<DumpResponse> {
    assertDumpable(request);
    if (this.running >= MAX_RUNNING) {
      throw new UserFacingError(
        'UNAVAILABLE',
        'Two dumps are already running. Wait for one to finish, or stop it.',
      );
    }
    const path = await this.options.chooseTarget(request);
    if (path === null) return { path: null, job: null };

    const { connectionId, database, collection } = request;
    const spec = { kind: 'dump', connectionId, database, collection } as const;
    this.running += 1;
    try {
      const job = this.options.jobs.start(spec, (control) =>
        this.dump(request, path, control).finally(() => {
          this.running -= 1;
        }),
      );
      return { path, job };
    } catch (error: unknown) {
      this.running -= 1;
      throw error;
    }
  }

  private async dump(request: DumpRequest, path: string, job: JobControl): Promise<JobReport> {
    const { operations, logger } = this.options;
    const { connectionId, form, gzip } = request;
    const partial = `${path}.partial`;
    // Only what this dump made may be removed.
    let made = false;
    const stop = () => {
      operations.cancel(job.jobId);
    };
    job.signal.addEventListener('abort', stop, { once: true });
    try {
      const { documents, plan } = await operations.run(
        'dump',
        connectionId,
        async (client, signal) => {
          const db = client.db(request.database);
          const plan = planDump(await listed(db), request.collection);
          if (form === 'directory') {
            assertDirectoryNames(plan);
            await assertNewFolder(path);
            await createPartialFolder(partial);
          }
          made = true;
          const documents = await this.throughHost(client.db(request.database), request, plan, {
            partial,
            job,
            signal,
            serverVersion: await serverVersion(db),
          });
          return { documents, plan };
        },
        job.jobId,
      );
      try {
        await rename(partial, path);
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
        throw new UserFacingError('INTERNAL', `The dump could not be saved (${code}).`);
      }
      logger.info('dump.completed', {
        form,
        gzip,
        documents,
        collections: plan.listings.length,
      });
      const { leftOut } = plan;
      return {
        ...EMPTY_JOB_REPORT,
        written: documents,
        message:
          leftOut > 0 ? `${leftOut.toLocaleString('en')} system collections left out.` : null,
      };
    } catch (error: unknown) {
      if (made) {
        await rm(partial, {
          recursive: true,
          force: true,
          maxRetries: REMOVE_RETRIES,
          retryDelay: 100,
        });
      }
      throw error;
    } finally {
      job.signal.removeEventListener('abort', stop);
    }
  }

  private async throughHost(
    db: Db,
    request: DumpRequest,
    plan: DumpPlan,
    run: { partial: string; job: JobControl; signal: AbortSignal; serverVersion: string },
  ): Promise<number> {
    const { fork, logger, toolVersion } = this.options;
    const { partial, job, signal, serverVersion } = run;
    const metadata: DumpTaskInput['metadata'] = [];
    for (const listing of plan.listings) {
      const indexes = listing.type === 'view' ? [] : await indexesOf(db, listing.name);
      metadata.push(dumpMetadataEntry(listing, indexes));
    }
    const totalBytes = await dataSize(db, plan.sections);
    const input: DumpTaskInput = {
      path: partial,
      form: request.form,
      gzip: request.gzip,
      database: request.database,
      serverVersion,
      toolVersion,
      metadata,
      // Those past the ones read are written empty.
      sections: request.form === 'archive' ? [...plan.sections, ...plan.views] : plan.sections,
    };

    let host: DataHostProcess;
    try {
      host = await DataHostProcess.start({ fork, logger });
    } catch {
      throw new UserFacingError('UNAVAILABLE', 'The dump could not start. Try again.');
    }
    const outcome = host.run('dump', input, DumpTaskSummarySchema);
    const stop = () => {
      host.cancel();
    };
    signal.addEventListener('abort', stop, { once: true });
    let documents = 0;
    let bytes = 0;
    const send = async (batch: Parameters<DataHostProcess['send']>[0], section: number) => {
      await host.send({ ...batch, section });
      documents += batch.documents;
      bytes += batch.bytes.length;
      job.progress({
        documents,
        bytes,
        ...(totalBytes !== undefined && { totalBytes }),
      });
    };
    try {
      for (const [section, name] of plan.sections.entries()) {
        const packer = new BatchPacker();
        const cursor = db
          .collection(name)
          .find<Uint8Array>({}, { ...PRESERVE_TYPES, raw: true, batchSize: BATCH_SIZE, signal });
        try {
          for await (const document of cursor) {
            for (const batch of packer.add(document)) await send(batch, section);
          }
        } finally {
          await cursor.close().catch(() => undefined);
        }
        const last = packer.flush();
        if (last) await send(last, section);
      }
      host.endBatches();
    } catch (error: unknown) {
      // A host that ended says why through its outcome. Anything else is the cursor's.
      if (!(error instanceof DataHostError)) {
        host.cancel();
        await outcome;
        throw error;
      }
    } finally {
      signal.removeEventListener('abort', stop);
    }
    const ended = await outcome;
    signal.throwIfAborted();
    if (ended.kind !== 'done') throw dumpFailure(ended);
    if (ended.summary.documents !== documents) {
      throw new UserFacingError('INTERNAL', 'The dump does not hold every document it was sent.');
    }
    return documents;
  }
}

async function serverVersion(db: Db): Promise<string> {
  const { version } = await db.command({ buildInfo: 1 });
  return typeof version === 'string' ? version : 'unknown';
}
