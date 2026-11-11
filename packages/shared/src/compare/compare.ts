// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH, QuerySchema } from '../query/query';

/**
 * Basic data compare: two collections, or two query results, matched by
 * `_id`. Compare only reads. Each side runs as an aggregation sorted by
 * `_id`, and main merges the two as they stream, so memory does not grow
 * with the collections. What is kept are the first differences' ids and
 * changed paths, never document values; a difference's documents are read
 * again when the user opens it.
 */

/** Differences kept for the list; more are counted, and the export has them all. */
export const COMPARE_KEPT_MAX = 10_000;
/** The largest `_id` kept, in characters of canonical Extended JSON. */
export const COMPARE_ID_MAX_LENGTH = 16_384;
/** The largest page of differences the renderer asks for. */
export const COMPARE_PAGE_MAX = 500;
/** The most field changes kept per document (core's MAX_FIELD_CHANGES). */
export const COMPARE_CHANGES_MAX = 50;
/** Compares running at once. */
export const COMPARES_RUNNING_MAX = 2;

/**
 * One side: a collection (or view) of a connection, whole, filtered by a
 * Fields-mode query, or put through a pipeline that only reads.
 */
export const CompareSideSchema = z
  .strictObject({
    connectionId: z.uuid(),
    database: DatabaseNameSchema,
    collection: CollectionNameSchema,
    query: QuerySchema.optional(),
    /** A pipeline's text, as the builder writes it; refused if it writes. */
    pipeline: z.string().max(QUERY_TEXT_MAX_LENGTH).optional(),
  })
  .refine((side) => side.query === undefined || side.pipeline === undefined, {
    message: 'A side is a query or a pipeline, not both',
  });
export type CompareSide = z.infer<typeof CompareSideSchema>;

export const CompareOptionsSchema = z.strictObject({
  /** Whether fields in another order make documents differ (off by default). */
  keyOrder: z.boolean(),
  /** Whether Int32 1 and Double 1.0 differ (on by default). */
  numberTypes: z.boolean(),
});
export type CompareOptionsInput = z.infer<typeof CompareOptionsSchema>;

export const compareStatuses = ['added', 'removed', 'changed'] as const;
/** `removed`: only on the left; `added`: only on the right; `changed`: on both, different. */
export type CompareStatus = (typeof compareStatuses)[number];

export const compareStates = ['running', 'succeeded', 'failed', 'cancelled'] as const;
export type CompareState = (typeof compareStates)[number];

const CountSchema = z.number().int().nonnegative();

export const CompareCountsSchema = z.object({
  /** Documents read from each side. */
  left: CountSchema,
  right: CountSchema,
  added: CountSchema,
  removed: CountSchema,
  changed: CountSchema,
  same: CountSchema,
});
export type CompareCounts = z.infer<typeof CompareCountsSchema>;

export const emptyCompareCounts: CompareCounts = {
  left: 0,
  right: 0,
  added: 0,
  removed: 0,
  changed: 0,
  same: 0,
};

/**
 * Why a compare stopped: an IPC error code (`NOT_CONNECTED`, `INVALID_QUERY`,
 * `TIMEOUT`, …) or one of compare's own: a document without `_id`, the same
 * `_id` twice on one side, or a side not in the order Burrowly expects.
 */
export const compareOwnErrors = ['NO_ID', 'DUPLICATE_ID', 'OUT_OF_ORDER'] as const;

export const CompareSummarySchema = z.object({
  compareId: z.uuid(),
  jobId: z.uuid(),
  state: z.enum(compareStates),
  counts: CompareCountsSchema,
  /** Differences kept for the list (at most COMPARE_KEPT_MAX). */
  kept: CountSchema,
  error: z.object({ code: z.string().max(64), message: z.string().max(1000) }).nullable(),
});
export type CompareSummary = z.infer<typeof CompareSummarySchema>;

export const FieldChangeSchema = z.object({
  path: z.array(z.string().max(1024)).max(200),
  change: z.enum(['added', 'removed', 'changed', 'type', 'typeOnly', 'order']),
});
export type FieldChangeEntry = z.infer<typeof FieldChangeSchema>;

export const CompareEntrySchema = z.object({
  /** The document's `_id`, as canonical Extended JSON. */
  id: z.string().max(COMPARE_ID_MAX_LENGTH),
  status: z.enum(compareStatuses),
  /** For `changed`: the fields that differ, and how many more. */
  changes: z.array(FieldChangeSchema).max(COMPARE_CHANGES_MAX),
  more: CountSchema,
});
export type CompareEntry = z.infer<typeof CompareEntrySchema>;

/** `compare:start`: starts a compare; it runs as a job (kind `compare`). */
export const CompareStartRequestSchema = z.strictObject({
  compareId: z.uuid(),
  left: CompareSideSchema,
  right: CompareSideSchema,
  options: CompareOptionsSchema,
});
export type CompareStartRequest = z.infer<typeof CompareStartRequestSchema>;
export const CompareStartResponseSchema = z.object({ jobId: z.uuid() });
export type CompareStartResponse = z.infer<typeof CompareStartResponseSchema>;

/** `compare:result`: a page of the differences kept, of one status or all. */
export const CompareResultRequestSchema = z.strictObject({
  compareId: z.uuid(),
  status: z.enum(compareStatuses).optional(),
  offset: CountSchema,
  limit: z.number().int().min(1).max(COMPARE_PAGE_MAX),
});
export type CompareResultRequest = z.infer<typeof CompareResultRequestSchema>;
export const CompareResultResponseSchema = z.object({
  summary: CompareSummarySchema,
  entries: z.array(CompareEntrySchema).max(COMPARE_PAGE_MAX),
  /** Entries kept of the status asked for. */
  total: CountSchema,
});
export type CompareResultResponse = z.infer<typeof CompareResultResponseSchema>;

/** `compare:documents`: both sides' document of one `_id`, read again now. */
export const CompareDocumentsRequestSchema = z.strictObject({
  compareId: z.uuid(),
  id: z.string().min(1).max(COMPARE_ID_MAX_LENGTH),
});
export type CompareDocumentsRequest = z.infer<typeof CompareDocumentsRequestSchema>;
export const CompareDocumentsResponseSchema = z.object({
  /** Canonical Extended JSON; null when that side has no such document now. */
  left: z
    .string()
    .max(16 * 1024 * 1024 + 4096)
    .nullable(),
  right: z
    .string()
    .max(16 * 1024 * 1024 + 4096)
    .nullable(),
  changes: z.array(FieldChangeSchema).max(COMPARE_CHANGES_MAX),
  more: CountSchema,
  /** The documents no longer differ as they did when the compare ran. */
  changedSince: z.boolean(),
});
export type CompareDocumentsResponse = z.infer<typeof CompareDocumentsResponseSchema>;

/** `compare:export`: runs the compare again, writing every difference to a file main asks for. */
export const CompareExportRequestSchema = z.strictObject({ compareId: z.uuid() });
export type CompareExportRequest = z.infer<typeof CompareExportRequestSchema>;
/** Null when the user cancelled the Save dialog. */
export const CompareExportResponseSchema = z.object({ jobId: z.uuid().nullable() });
export type CompareExportResponse = z.infer<typeof CompareExportResponseSchema>;

/** The push event `compare:progress`, a few times a second at most and when it ends. */
export const CompareProgressSchema = CompareSummarySchema;
export type CompareProgress = z.infer<typeof CompareProgressSchema>;
