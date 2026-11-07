// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  FILE_FAULT,
  JOB_REPORT_MAX_FAILURES,
  RestoreInspectTaskSummarySchema,
  RestoreTaskSummarySchema,
  type ConflictMode,
  type DataBatch,
  type JobReport,
  type RestoreChooseRequest,
  type RestoreChooseResponse,
  type RestoreForm,
  type RestoreInspectTaskSummary,
  type RestorePreviewRequest,
  type RestorePreviewResponse,
  type RestoreRunRequest,
  type RestoreRunResponse,
  type RestoreTaskSummary,
  type RestoredCollection,
} from '@burrowly/shared';
import type { BatchOutcome } from '../edit/batch-write';
import type { RestoreStep } from '../edit/restore-writes';
import type { WriteService } from '../edit/write-service';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { DataHostProcess, type DataChild, type DataHostOutcome } from './data-host-process';
import type { JobControl, JobRunner } from './job-runner';
import {
  planRestore,
  previewedCollections,
  restorableDatabases,
  type RestoreItem,
  type RestorePlan,
} from './restore-plan';

/*
 * Restores a dump into a database. Main holds the path and the driver; a
 * data host reads the dump and sends each collection's documents in
 * batches, which go through the write service like an import's. A
 * collection that replaces another is staged first, under a name of its
 * own, and swapped in by a rename only once its documents and indexes are
 * all in: until then the collection it replaces is as it was. Logs hold
 * codes and counts, never names from the dump.
 */

/** Dumps chosen and not yet restored; the oldest goes first. */
const MAX_SOURCES = 8;
const PREVIEW_LIFETIME_MS = 30 * 60_000;
/** Restores running at once: each may drop and swap, so one is plenty. */
const MAX_RUNNING = 1;

interface Source {
  path: string;
  form: RestoreForm;
  modified: number;
  inspection?: RestoreInspectTaskSummary;
}

interface Preview {
  sourceId: string;
  source: Source;
  connectionId: string;
  database: string;
  collection: string | null;
  mode: ConflictMode;
  bypassValidation: boolean;
  plan: RestorePlan;
  expiresAt: number;
}

export interface RestoreServiceOptions {
  writes: Pick<WriteService, 'restoreTarget' | 'restoreStep' | 'writeBatch' | 'cancel'>;
  jobs: Pick<JobRunner, 'start'>;
  /** Shows the native Open dialog for a file or a folder; null when cancelled. */
  chooseSource: (form: RestoreForm) => Promise<string | null>;
  fork: () => DataChild;
  logger: Logger;
  now?: () => number;
}

/** A collection's place in a run: where its documents go, and what became of it. */
interface Target {
  item: RestoreItem;
  /** Where documents are written: the collection, its staging copy, or its buckets. */
  collection: string | null;
  /** The staging collection, while it exists. */
  staged: string | null;
  mode: ConflictMode;
  buckets: boolean;
  result: RestoredCollection;
}

/** Why a run ended early, for the report. */
interface Stop {
  errorCode: string;
  message: string | null;
}

const stagingName = (jobId: string, index: number) =>
  `burrowly-restore-${jobId.slice(0, 8)}-${index}`;

/** A host's refusal of a dump, in words. It holds a code and numbers, never what the dump holds. */
function dumpFailure(ended: Exclude<DataHostOutcome<unknown>, { kind: 'done' }>): UserFacingError {
  if (ended.kind === 'ended') {
    return new UserFacingError('INTERNAL', 'The dump could not be read: reading stopped early.');
  }
  const { code } = ended;
  if (code === 'notAnArchive') {
    return new UserFacingError('INVALID_REQUEST', 'This file is not a dump archive.');
  }
  if (code === 'notAFolder' || code === 'notAFile') {
    return new UserFacingError('INVALID_REQUEST', 'Choose the dump again.');
  }
  if (code === 'tooManyCollections') {
    return new UserFacingError('INVALID_REQUEST', 'This dump holds too many collections.');
  }
  const reason = code.startsWith(FILE_FAULT) ? code.slice(FILE_FAULT.length) : code;
  return new UserFacingError('INVALID_REQUEST', `The dump could not be read (${reason}).`);
}

const stopFrom = (error: unknown): Stop =>
  error instanceof UserFacingError
    ? { errorCode: error.code, message: error.message }
    : { errorCode: 'INTERNAL', message: null };

export class RestoreService {
  private readonly sources = new Map<string, Source>();
  private readonly previews = new Map<string, Preview>();
  private running = 0;

  constructor(private readonly options: RestoreServiceOptions) {}

  /**
   * Asks the user for an archive or a dump folder, and reads what it holds.
   * Only main ever knows its path.
   */
  async choose({ form }: RestoreChooseRequest): Promise<RestoreChooseResponse> {
    const path = await this.options.chooseSource(form);
    if (path === null) return { source: null };
    const source = await this.described(path, form);
    // Read at once, so that a file that is no dump is refused before any choice is made.
    source.inspection = await this.inspect(source);
    const sourceId = randomUUID();
    this.sources.set(sourceId, source);
    for (const id of this.sources.keys()) {
      if (this.sources.size <= MAX_SOURCES) break;
      this.forget(id);
    }
    const databases = restorableDatabases(source.inspection.namespaces);
    return { source: { sourceId, name: basename(path), form, databases } };
  }

  /**
   * What a restore would do to each collection, and what it leaves out.
   * Writes nothing, and refuses read-only connections before reading the
   * server. What is kept under the returned id is what runs.
   */
  async preview(request: RestorePreviewRequest): Promise<RestorePreviewResponse> {
    const { sourceId, connectionId, database, collection, mode, bypassValidation } = request;
    const target = await this.options.writes.restoreTarget({ connectionId, database });
    const source = await this.current(sourceId);
    const inspection = source.inspection ?? (await this.inspect(source));
    source.inspection = inspection;
    const plan = planRestore(inspection.namespaces, inspection.others, request, target);

    const now = this.now();
    for (const [id, kept] of this.previews) {
      if (kept.sourceId === sourceId || kept.expiresAt <= now) this.previews.delete(id);
    }
    const previewId = randomUUID();
    this.previews.set(previewId, {
      sourceId,
      source,
      connectionId,
      database,
      collection,
      mode,
      bypassValidation,
      plan,
      expiresAt: now + PREVIEW_LIFETIME_MS,
    });
    return {
      previewId,
      databases: plan.databases,
      sourceDatabase: plan.sourceDatabase,
      collections: previewedCollections(plan),
      leftOut: plan.leftOut,
      leftOutCount: plan.leftOutCount,
      leftovers: plan.leftovers,
      needsConfirmation: plan.needsConfirmation,
      confirmationName: plan.confirmationName,
    };
  }

  /** Starts a previewed restore, once, as a job. Replacing needs the name the preview asked for. */
  async run({
    previewId,
    confirmation,
    removeLeftovers,
  }: RestoreRunRequest): Promise<RestoreRunResponse> {
    const preview = this.previews.get(previewId);
    if (!preview || preview.expiresAt <= this.now()) {
      this.previews.delete(previewId);
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This preview has expired. Preview the restore again.',
      );
    }
    const { plan, connectionId, database, collection } = preview;
    if (plan.needsConfirmation && confirmation !== plan.confirmationName) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        `Type the name, ${plan.confirmationName}, to confirm replacing stored data.`,
      );
    }
    if (this.running >= MAX_RUNNING) {
      throw new UserFacingError(
        'UNAVAILABLE',
        'A restore is already running. Wait for it to finish, or stop it.',
      );
    }
    await this.assertUnchanged(preview.source);
    this.previews.delete(previewId);
    this.sources.delete(preview.sourceId);

    const spec = { kind: 'restore', connectionId, database, collection } as const;
    this.running += 1;
    try {
      const job = this.options.jobs.start(spec, (control) =>
        this.restore(preview, removeLeftovers, control).finally(() => {
          this.running -= 1;
        }),
      );
      return { job };
    } catch (error: unknown) {
      this.running -= 1;
      throw error;
    }
  }

  private async restore(
    preview: Preview,
    removeLeftovers: boolean,
    job: JobControl,
  ): Promise<JobReport> {
    const { plan, connectionId, database } = preview;
    const { writes, logger } = this.options;
    const step = (change: RestoreStep) =>
      writes.restoreStep(job.jobId, connectionId, database, change);
    const targets = plan.items.map((item, index) => this.targetOf(preview, item, index, job));
    const run = new RestoreRun(targets, plan.sectionItems);

    try {
      if (removeLeftovers) {
        for (const name of plan.leftovers) await step({ kind: 'drop', name });
      }
      await this.prepare(targets, step, job);
      await this.writeDocuments(preview, run, job);
      if (!run.stop) await this.buildIndexes(targets, step, run, job);
      if (!run.stop) await this.swapIn(targets, step, run, job);
      if (!run.stop) await this.createViews(targets, step, run, job);
    } catch (error: unknown) {
      run.stop ??= stopFrom(error);
    }
    if (job.signal.aborted) run.stop = { errorCode: 'CANCELLED', message: null };

    const leftBehind = await this.cleanUp(targets, step);
    const report = run.report(leftBehind);
    logger.info('restore.ended', {
      collections: targets.length,
      written: report.written,
      failed: report.failed,
      outcome: report.errorCode ?? 'ok',
    });
    return report;
  }

  /** Where a collection's documents go. */
  private targetOf(preview: Preview, item: RestoreItem, index: number, job: JobControl): Target {
    const timeseries = item.type === 'timeseries';
    let collection: string | null = item.name;
    if (item.action === 'keep' || item.type === 'view') collection = null;
    else if (timeseries) collection = `system.buckets.${item.name}`;
    else if (item.action === 'replace') collection = stagingName(job.jobId, index);
    return {
      item,
      collection,
      staged: null,
      // A new or staged collection has nothing to clash with but the dump's own repeats.
      mode: item.action === 'add' ? preview.mode : preview.mode === 'stop' ? 'stop' : 'skip',
      buckets: timeseries,
      result: {
        name: item.name,
        state: item.action === 'keep' ? 'kept' : 'failed',
        written: 0,
        skipped: 0,
        failed: 0,
        indexesFailed: 0,
      },
    };
  }

  /** Creates what documents are written into. A time-series collection cannot be staged. */
  private async prepare(
    targets: readonly Target[],
    step: (change: RestoreStep) => Promise<void>,
    job: JobControl,
  ): Promise<void> {
    for (const target of targets) {
      job.signal.throwIfAborted();
      const { item } = target;
      if (item.action === 'keep' || item.type === 'view') continue;
      if (item.type === 'timeseries') {
        if (item.action === 'replace') await step({ kind: 'drop', name: item.name });
        if (item.action !== 'add') {
          await step({ kind: 'create', name: item.name, options: item.options });
        }
        continue;
      }
      if (item.action === 'add') continue;
      const name = target.collection ?? item.name;
      // Noted before it is made, so that a failure part way removes it.
      if (item.action === 'replace') target.staged = name;
      await step({ kind: 'create', name, options: item.options });
    }
  }

  private async writeDocuments(preview: Preview, run: RestoreRun, job: JobControl): Promise<void> {
    const { plan, source, connectionId, database, bypassValidation } = preview;
    if (plan.sections.length === 0) return;
    const { writes } = this.options;
    const host = await this.started();
    const totalBytes =
      source.form === 'archive'
        ? (source.inspection?.bytes ?? 0)
        : plan.sectionItems.reduce((total, index) => total + (plan.items[index]?.bytes ?? 0), 0);
    let bytes = 0;
    const show = () => {
      job.progress({ documents: run.processed, bytes, totalBytes });
    };

    const onBatch = async (batch: DataBatch) => {
      const target = run.arrived(batch);
      if (!target?.collection) {
        // A section main did not ask for: the host is not to be trusted any further.
        run.stop ??= { errorCode: 'INTERNAL', message: 'The dump could not be read.' };
        host.cancel();
        return;
      }
      try {
        const outcome = await writes.writeBatch(
          {
            jobId: job.jobId,
            connectionId,
            database,
            collection: target.collection,
            mode: target.mode,
            bypassValidation,
            buckets: target.buckets,
          },
          batch,
        );
        run.add(target, outcome, batch.first ?? 1);
        if (outcome.stopped) {
          run.stop ??= {
            errorCode: target.mode === 'stop' ? 'CONFLICT' : 'WRITE_REFUSED',
            message: outcome.message,
          };
          host.cancel();
        }
      } catch (error: unknown) {
        run.stop ??= stopFrom(error);
        host.cancel();
      }
      show();
    };

    const running = host.run(
      'restore',
      { path: source.path, form: source.form, sections: plan.sections },
      RestoreTaskSummarySchema,
      {
        onBatch,
        onProgress: (progress) => {
          bytes = progress.bytes;
          show();
        },
      },
    );
    const cancel = () => {
      host.cancel();
      void writes.cancel(job.jobId);
    };
    if (job.signal.aborted) cancel();
    else job.signal.addEventListener('abort', cancel, { once: true });
    const ended = await running.finally(() => {
      job.signal.removeEventListener('abort', cancel);
    });
    if (run.stop || job.signal.aborted) return;
    if (ended.kind !== 'done') {
      const failure = dumpFailure(ended);
      const place =
        ended.kind === 'failed' && ended.position
          ? ` The dump stops being readable at document ${ended.position.document.toLocaleString('en')} of a collection.`
          : '';
      run.stop = { errorCode: 'FILE_FAULT', message: `${failure.message}${place}` };
      return;
    }
    if (!run.received(ended.summary)) {
      run.stop = {
        errorCode: 'INTERNAL',
        message: 'Not every document the dump holds arrived. Nothing was swapped in.',
      };
    }
  }

  /** Builds each collection's indexes. One the server refuses is counted, and the rest go on. */
  private async buildIndexes(
    targets: readonly Target[],
    step: (change: RestoreStep) => Promise<void>,
    run: RestoreRun,
    job: JobControl,
  ): Promise<void> {
    for (const target of targets) {
      const { item } = target;
      if (item.action === 'keep' || item.type === 'view') continue;
      const name = target.staged ?? item.name;
      for (const index of item.specs) {
        job.signal.throwIfAborted();
        try {
          await step({ kind: 'index', name, index });
        } catch (error: unknown) {
          if (job.signal.aborted) throw error;
          target.result.indexesFailed += 1;
          run.note(error);
        }
      }
    }
  }

  /**
   * Swaps each staged collection in, one at a time. A rename is atomic for
   * each collection, but the restore as a whole is not: a failure stops the
   * swaps, and the report says which were made.
   */
  private async swapIn(
    targets: readonly Target[],
    step: (change: RestoreStep) => Promise<void>,
    run: RestoreRun,
    job: JobControl,
  ): Promise<void> {
    for (const target of targets) {
      const { item, staged } = target;
      if (item.action === 'keep' || item.type === 'view') continue;
      if (staged === null) {
        target.result.state = 'restored';
        continue;
      }
      if (target.result.indexesFailed > 0) {
        target.result.state = 'notSwapped';
        continue;
      }
      job.signal.throwIfAborted();
      // A rename cannot replace a view or a time-series collection: those are dropped first.
      const other = item.targetType !== null && item.targetType !== 'collection';
      if (other) await step({ kind: 'drop', name: item.name });
      await step({ kind: 'rename', from: staged, to: item.name, dropTarget: !other });
      target.staged = null;
      target.result.state = 'restored';
    }
    if (targets.some(({ result }) => result.state === 'notSwapped')) {
      run.stop ??= {
        errorCode: 'INDEX_FAILED',
        message:
          'Some indexes could not be built, so those collections were not replaced. They are as they were.',
      };
    }
  }

  /** Views go last: they read from collections the restore has just written. */
  private async createViews(
    targets: readonly Target[],
    step: (change: RestoreStep) => Promise<void>,
    run: RestoreRun,
    job: JobControl,
  ): Promise<void> {
    for (const target of targets) {
      const { item } = target;
      if (item.type !== 'view' || item.action === 'keep') continue;
      job.signal.throwIfAborted();
      try {
        if (item.action === 'replace') await step({ kind: 'drop', name: item.name });
        await step({ kind: 'create', name: item.name, options: item.options });
        target.result.state = 'restored';
      } catch (error: unknown) {
        if (job.signal.aborted) throw error;
        run.note(error);
      }
    }
  }

  /**
   * Drops the staging collections still there, so that a collection that
   * was not swapped in leaves nothing behind. Returns how many could not be
   * dropped: the next preview lists them.
   */
  private async cleanUp(
    targets: readonly Target[],
    step: (change: RestoreStep) => Promise<void>,
  ): Promise<number> {
    let left = 0;
    for (const target of targets) {
      if (target.staged === null) continue;
      if (target.result.state === 'failed') target.result.state = 'notSwapped';
      try {
        await step({ kind: 'drop', name: target.staged });
        target.staged = null;
      } catch {
        left += 1;
      }
    }
    return left;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private forget(sourceId: string): void {
    this.sources.delete(sourceId);
    for (const [id, preview] of this.previews) {
      if (preview.sourceId === sourceId) this.previews.delete(id);
    }
  }

  private async inspect(source: Source): Promise<RestoreInspectTaskSummary> {
    const host = await this.started();
    const ended = await host.run(
      'restore-inspect',
      { path: source.path, form: source.form },
      RestoreInspectTaskSummarySchema,
      {},
    );
    if (ended.kind !== 'done') throw dumpFailure(ended);
    return ended.summary;
  }

  /** An archive must be a regular file and a dump folder a folder, neither through a link. */
  private async described(path: string, form: RestoreForm): Promise<Source> {
    let found;
    try {
      found = await lstat(path);
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
      throw new UserFacingError('INVALID_REQUEST', `The dump could not be read (${code}).`);
    }
    const fits = form === 'archive' ? found.isFile() : found.isDirectory();
    if (!fits) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        form === 'archive' ? 'Choose a dump archive file.' : 'Choose a dump folder.',
      );
    }
    return { path, form, modified: found.mtimeMs };
  }

  private async current(sourceId: string): Promise<Source> {
    const source = this.sources.get(sourceId);
    if (!source) throw new UserFacingError('INVALID_REQUEST', 'Choose the dump again.');
    await this.assertUnchanged(source);
    return source;
  }

  private async assertUnchanged(source: Source): Promise<void> {
    const now = await this.described(source.path, source.form);
    if (now.modified !== source.modified) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'The dump has changed since it was chosen. Choose it again.',
      );
    }
  }

  private async started(): Promise<DataHostProcess> {
    const { fork, logger } = this.options;
    try {
      return await DataHostProcess.start({ fork, logger });
    } catch {
      throw new UserFacingError('UNAVAILABLE', 'The dump could not be opened. Try again.');
    }
  }
}

/** A restore's counts, as batches and steps come back. */
class RestoreRun {
  readonly failures: JobReport['failures'] = [];
  stop: Stop | undefined;
  /** The first refusal of an index or a view, for the report. */
  private noted: string | null = null;
  /** Documents that arrived, by section. */
  private readonly counts: number[];

  constructor(
    private readonly targets: readonly Target[],
    private readonly sectionItems: readonly number[],
  ) {
    this.counts = sectionItems.map(() => 0);
  }

  get processed(): number {
    return this.targets.reduce(
      (total, { result }) => total + result.written + result.skipped + result.failed,
      0,
    );
  }

  /** The collection a batch is for; undefined when the host named a section main never asked for. */
  arrived({ section, documents }: DataBatch): Target | undefined {
    if (section === undefined || section >= this.counts.length) return undefined;
    this.counts[section] = (this.counts[section] ?? 0) + documents;
    return this.targets[this.sectionItems[section] ?? -1];
  }

  add(target: Target, outcome: BatchOutcome, first: number): void {
    const { result } = target;
    result.written += outcome.inserted + outcome.updated;
    result.skipped += outcome.skipped;
    result.failed += outcome.failed;
    for (const { index, code } of outcome.failures) {
      if (this.failures.length >= JOB_REPORT_MAX_FAILURES) break;
      this.failures.push({ document: first + index, code, collection: result.name });
    }
  }

  /** Whether the host's count of each collection's documents is what arrived. */
  received(summary: RestoreTaskSummary): boolean {
    return (
      summary.documents.length === this.counts.length &&
      summary.documents.every((count, section) => count === this.counts[section])
    );
  }

  note(error: unknown): void {
    this.noted ??= error instanceof UserFacingError ? error.message : null;
  }

  report(leftBehind: number): JobReport {
    const results = this.targets.map(({ result }) => result);
    const sum = (key: 'written' | 'skipped' | 'failed') =>
      results.reduce((total, result) => total + result[key], 0);
    const indexes = results.reduce((total, { indexesFailed }) => total + indexesFailed, 0);
    const notes = [
      this.stop?.message,
      indexes > 0 ? `${indexes.toLocaleString('en')} indexes could not be built.` : null,
      this.noted,
      leftBehind > 0
        ? `${leftBehind.toLocaleString('en')} staging collections could not be removed. The next restore preview offers to remove them.`
        : null,
    ].filter((note): note is string => typeof note === 'string' && note.length > 0);
    const message = notes.length > 0 ? notes.join(' ').slice(0, 1000) : null;
    return {
      written: sum('written'),
      skipped: sum('skipped'),
      failed: sum('failed'),
      failures: this.failures,
      withoutId: 0,
      errorCode: this.stop?.errorCode ?? null,
      message,
      collections: results,
    };
  }
}
