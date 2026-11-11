// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { DataPositionSchema } from './host-protocol';

/** A check reads a whole file as an import would, and writes nothing. */
export const jobKinds = [
  'export',
  'import',
  'check',
  'dump',
  'restore',
  'gridfsUpload',
  'gridfsDownload',
  'compare',
] as const;
export type JobKind = (typeof jobKinds)[number];

export const jobStates = ['running', 'cancelling', 'succeeded', 'failed', 'cancelled'] as const;
export type JobState = (typeof jobStates)[number];

/** Faults a report lists one by one; past it they are only counted. */
export const JOB_REPORT_MAX_FAILURES = 20;

const CountSchema = z.number().int().nonnegative();

/** Collections a report lists one by one. */
export const JOB_REPORT_MAX_COLLECTIONS = 10_000;

/**
 * Where one collection of a restore ended. `restored`: its documents are in
 * place. `notSwapped`: it was staged, and the collection it would have
 * replaced is as it was. `failed`: the run stopped while it was written.
 * `kept`: it was left as it was, as the preview said.
 */
export const restoredStates = ['restored', 'notSwapped', 'failed', 'kept'] as const;
export type RestoredState = (typeof restoredStates)[number];

export const RestoredCollectionSchema = z.object({
  name: z.string().max(1024),
  state: z.enum(restoredStates),
  written: CountSchema,
  skipped: CountSchema,
  failed: CountSchema,
  /** Indexes the server would not build. */
  indexesFailed: CountSchema,
});
export type RestoredCollection = z.infer<typeof RestoredCollectionSchema>;

/** A long-running operation, as the UI shows it. Holds no paths and no document values. */
export const JobInfoSchema = z.object({
  jobId: z.uuid(),
  kind: z.enum(jobKinds),
  connectionId: z.uuid(),
  database: DatabaseNameSchema.nullable(),
  collection: CollectionNameSchema.nullable(),
  state: z.enum(jobStates),
  startedAt: z.number().int(),
  finishedAt: z.number().int().nullable(),
  documents: CountSchema,
  bytes: CountSchema,
  /** Null until the job's size is known. */
  totalBytes: CountSchema.nullable(),
});
export type JobInfo = z.infer<typeof JobInfoSchema>;

/** What a job did, kept after it ends so that a reloaded window can still show it. */
export const JobReportSchema = z.object({
  written: CountSchema,
  skipped: CountSchema,
  failed: CountSchema,
  /** The first faults, each by position and code, and by collection in a restore. */
  failures: z
    .array(
      DataPositionSchema.extend({
        code: z.string().max(64),
        collection: z.string().max(1024).optional(),
      }),
    )
    .max(JOB_REPORT_MAX_FAILURES),
  /** Documents with no `_id`: running the same file again would insert them again. */
  withoutId: CountSchema,
  /** Why the job as a whole stopped. */
  errorCode: z.string().max(64).nullable(),
  /** The same for the user, when main has words for it. May quote the server, so never logged. */
  message: z.string().max(1000).nullable(),
  /** A restore's collections: what each one came to. */
  collections: z.array(RestoredCollectionSchema).max(JOB_REPORT_MAX_COLLECTIONS).optional(),
});
export type JobReport = z.infer<typeof JobReportSchema>;

export const JobListRequestSchema = z.strictObject({});
export const JobListResponseSchema = z.object({ jobs: z.array(JobInfoSchema) });
export type JobListResponse = z.infer<typeof JobListResponseSchema>;

export const JobCancelRequestSchema = z.strictObject({ jobId: z.uuid() });
export type JobCancelRequest = z.infer<typeof JobCancelRequestSchema>;

export const JobResultRequestSchema = z.strictObject({ jobId: z.uuid() });
export type JobResultRequest = z.infer<typeof JobResultRequestSchema>;

export const JobResultResponseSchema = z.object({
  job: JobInfoSchema,
  /** Null while the job runs. */
  report: JobReportSchema.nullable(),
});
export type JobResultResponse = z.infer<typeof JobResultResponseSchema>;

/**
 * What an import or restore does with a document whose `_id` already exists.
 * Stop ends the run; skip leaves the stored document; replace puts the new
 * one in its place; merge sets the new one's fields and keeps the others.
 */
export const conflictModes = ['stop', 'skip', 'replace', 'merge'] as const;
export type ConflictMode = (typeof conflictModes)[number];
