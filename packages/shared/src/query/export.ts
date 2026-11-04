// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema, SortSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QuerySchema, ScriptTextSchema } from './query';

export const exportFormats = ['json', 'csv'] as const;
export type ExportFormat = (typeof exportFormats)[number];

/**
 * How JSON files spell types. Relaxed is the most readable but loses number
 * types; extended and canonical keep every type, and extended stays plainer.
 */
export const exportJsonModes = ['relaxed', 'extended', 'canonical'] as const;
export type ExportJsonMode = (typeof exportJsonModes)[number];

/** Columns a CSV export may have: one per distinct field path. */
export const MAX_CSV_COLUMNS = 10_000;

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
  format: z.enum(exportFormats),
  /** JSON only: how Extended JSON spells types. */
  jsonMode: z.enum(exportJsonModes),
  /** CSV only: cells a spreadsheet would read as a formula start with an apostrophe. */
  formulaProtection: z.boolean(),
});
export type ExportRequest = z.infer<typeof ExportRequestSchema>;

export const ExportResponseSchema = z.object({
  /** Where the file was written; null when the user closed the Save dialog. */
  path: z.string().max(4096).nullable(),
  documents: z.number().int().nonnegative(),
});
export type ExportResponse = z.infer<typeof ExportResponseSchema>;

export const ExportCancelRequestSchema = z.strictObject({ exportId: RequestIdSchema });
export type ExportCancelRequest = z.infer<typeof ExportCancelRequestSchema>;

/** Sent while an export runs, a few times a second at most. */
export const ExportProgressSchema = z.object({
  exportId: RequestIdSchema,
  documents: z.number().int().nonnegative(),
});
export type ExportProgress = z.infer<typeof ExportProgressSchema>;
