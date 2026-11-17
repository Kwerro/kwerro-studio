// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema, SortSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH, QuerySchema, ScriptTextSchema } from './query';

export const exportFormats = ['json', 'csv', 'bson'] as const;
export type ExportFormat = (typeof exportFormats)[number];

/**
 * How JSON files spell types. Relaxed is the most readable but loses number
 * types; extended and canonical keep every type, and extended stays plainer.
 */
export const exportJsonModes = ['relaxed', 'extended', 'canonical'] as const;
export type ExportJsonMode = (typeof exportJsonModes)[number];

/** Columns a CSV export may have: one per distinct field path. */
export const MAX_CSV_COLUMNS = 10_000;

/** One field to move on the way out: to another name, or out when `target` is null. */
export const ExportFieldSchema = z.strictObject({
  source: z.string().min(1).max(4_096),
  target: z.string().max(1_024).nullable(),
});
export type ExportField = z.infer<typeof ExportFieldSchema>;

/**
 * Exports what a query selects to a file the user picks. The renderer never
 * names the file: main shows the Save dialog. Cancel it with `export:cancel`.
 */
export const ExportRequestSchema = z.strictObject({
  exportId: RequestIdSchema,
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
  /** The query's text, parsed again in main, as for `browse:find`. */
  query: QuerySchema.pick({ filter: true, projection: true, skip: true, limit: true }).extend({
    script: ScriptTextSchema,
  }),
  sort: SortSchema,
  /**
   * An aggregation's output instead of the query's, as `aggregate:run` takes
   * it: the stages, or a Script-mode `aggregate(…)` statement. Main parses it
   * again and refuses `$out`, `$merge` and `$changeStream`; `query` and `sort`
   * are then not used.
   */
  pipeline: z
    .strictObject({
      text: z.string().max(QUERY_TEXT_MAX_LENGTH),
      script: ScriptTextSchema,
    })
    .optional(),
  format: z.enum(exportFormats),
  /** JSON only: how Extended JSON spells types. */
  jsonMode: z.enum(exportJsonModes),
  /** CSV only: cells a spreadsheet would read as a formula start with an apostrophe. */
  formulaProtection: z.boolean(),
  /**
   * Fields to rename, skip or put first; the rest follow as they are. BSON
   * with no fields here is written byte for byte.
   */
  fields: z.array(ExportFieldSchema).max(MAX_CSV_COLUMNS).optional(),
});
export type ExportRequest = z.infer<typeof ExportRequestSchema>;

export const ExportResponseSchema = z.object({
  /** Where the file was written; null when the user closed the Save dialog. */
  path: z.string().max(4096).nullable(),
  documents: z.number().int().nonnegative(),
});
export type ExportResponse = z.infer<typeof ExportResponseSchema>;

/** What main asks a data host to do for an export. The paths are main's, from the Save dialog. */
export const ExportTaskInputSchema = z.strictObject({
  path: z.string().min(1).max(4_096),
  rowsPath: z.string().min(1).max(4_096),
  format: z.enum(exportFormats),
  jsonMode: z.enum(exportJsonModes),
  formulaProtection: z.boolean(),
  fields: z.array(ExportFieldSchema).max(MAX_CSV_COLUMNS),
});
export type ExportTaskInput = z.infer<typeof ExportTaskInputSchema>;

export const ExportTaskSummarySchema = z.strictObject({
  documents: z.number().int().nonnegative(),
});
export type ExportTaskSummary = z.infer<typeof ExportTaskSummarySchema>;

/** A host's fault codes end with the system's code for a file, or the decoder's for a document. */
export const FILE_FAULT = 'file-';
export const DOCUMENT_FAULT = 'document-';

export const ExportCancelRequestSchema = z.strictObject({ exportId: RequestIdSchema });
export type ExportCancelRequest = z.infer<typeof ExportCancelRequestSchema>;

/** Sent while an export runs, a few times a second at most. */
export const ExportProgressSchema = z.object({
  exportId: RequestIdSchema,
  documents: z.number().int().nonnegative(),
});
export type ExportProgress = z.infer<typeof ExportProgressSchema>;
