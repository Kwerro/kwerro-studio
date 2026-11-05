// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { ExportFieldSchema, MAX_CSV_COLUMNS } from '../query/export';
import { DataFaultSchema } from './host-protocol';
import { conflictModes, JOB_REPORT_MAX_FAILURES, JobInfoSchema } from './jobs';

/*
 * Reading a file into a collection. Main shows the Open dialog and keeps the
 * path: the renderer holds only a source id. A preview keeps what it shows
 * under a preview id, and a run takes only that id, so that what runs is
 * exactly what was previewed.
 */

export const importFormats = ['json', 'csv', 'bson'] as const;
export type ImportFormat = (typeof importFormats)[number];

export const csvDelimiters = [',', ';', '\t', '|'] as const;
export type CsvDelimiter = (typeof csvDelimiters)[number];

export const csvValueTypes = [
  'string',
  'boolean',
  'int32',
  'int64',
  'double',
  'decimal128',
  'objectId',
  'date',
  'json',
] as const;
export type CsvValueType = (typeof csvValueTypes)[number];

export const textEncodings = ['utf-8', 'utf-16le', 'utf-16be'] as const;
export type TextEncoding = (typeof textEncodings)[number];

/** How many documents of the file a preview shows, and how much of each. */
export const IMPORT_PREVIEW_DOCUMENTS = 20;
export const IMPORT_PREVIEW_TEXT_LENGTH = 64 * 1024;
/** Documents looked at to list a JSON or BSON file's fields, and how many are listed. */
export const IMPORT_SAMPLE_DOCUMENTS = 100;
export const IMPORT_MAX_FIELDS = 1_000;
/** The longest name a CSV column may offer as a field. */
export const IMPORT_MAX_NAME_LENGTH = 1_024;

const CountSchema = z.number().int().nonnegative();
const FaultsSchema = z.array(DataFaultSchema).max(JOB_REPORT_MAX_FAILURES);

/** One file column, and the field and type it becomes. A column not listed is skipped. */
export const ImportColumnSchema = z.strictObject({
  column: CountSchema.max(MAX_CSV_COLUMNS),
  target: z.string().min(1).max(IMPORT_MAX_NAME_LENGTH),
  type: z.enum(csvValueTypes),
});
export type ImportColumn = z.infer<typeof ImportColumnSchema>;

/** How to read a file: its format, and what happens to its fields on the way in. */
export const ImportReadSchema = z.strictObject({
  format: z.enum(importFormats),
  /** CSV only. */
  delimiter: z.enum(csvDelimiters),
  /** CSV only: the first row names the columns. */
  header: z.boolean(),
  /** CSV only: the file is a Burrowly export, so its formula protection is undone. */
  ownExport: z.boolean(),
  /** CSV only: what each column becomes. */
  columns: z.array(ImportColumnSchema).max(MAX_CSV_COLUMNS),
  /** JSON and BSON: fields to rename, skip or put first. BSON with none stays byte for byte. */
  fields: z.array(ExportFieldSchema).max(MAX_CSV_COLUMNS),
});
export type ImportRead = z.infer<typeof ImportReadSchema>;

export const ImportChooseFileRequestSchema = z.strictObject({});

export const ImportChooseFileResponseSchema = z.object({
  /** Null when the user closed the Open dialog. */
  source: z
    .object({
      sourceId: z.uuid(),
      /** The file's name, without its folder. */
      name: z.string().max(1_024),
      size: CountSchema,
    })
    .nullable(),
});
export type ImportChooseFileResponse = z.infer<typeof ImportChooseFileResponseSchema>;

/** Looks at a chosen file. What is null here is worked out from the file. */
export const ImportInspectRequestSchema = z.strictObject({
  sourceId: z.uuid(),
  format: z.enum(importFormats).nullable(),
  delimiter: z.enum(csvDelimiters).nullable(),
  header: z.boolean(),
  ownExport: z.boolean(),
});
export type ImportInspectRequest = z.infer<typeof ImportInspectRequestSchema>;

const CsvInspectionSchema = z.object({
  delimiter: z.enum(csvDelimiters),
  /** Each column's name and the type its first rows suggest. */
  columns: z
    .array(
      z.object({
        name: z.string().max(IMPORT_MAX_NAME_LENGTH),
        type: z.enum(csvValueTypes),
      }),
    )
    .max(MAX_CSV_COLUMNS),
});

export const ImportInspectResponseSchema = z.object({
  format: z.enum(importFormats),
  /** How the text is encoded; null for BSON. */
  encoding: z.enum(textEncodings).nullable(),
  csv: CsvInspectionSchema.nullable(),
  /** JSON and BSON: the field paths seen in the first documents. */
  fields: z.array(z.string()).max(IMPORT_MAX_FIELDS),
  /** Documents among the first that could not be read. */
  faults: FaultsSchema,
  /** Where the file stops being readable, if it does so among the first documents. */
  fatal: DataFaultSchema.nullable(),
});
export type ImportInspectResponse = z.infer<typeof ImportInspectResponseSchema>;

const ImportTargetSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
});

export const ImportPreviewRequestSchema = ImportTargetSchema.extend({
  sourceId: z.uuid(),
  read: ImportReadSchema,
  mode: z.enum(conflictModes),
  /** Needs the `bypassDocumentValidation` privilege on the server. */
  bypassValidation: z.boolean(),
});
export type ImportPreviewRequest = z.infer<typeof ImportPreviewRequestSchema>;

export const ImportTargetInfoSchema = z.object({
  exists: z.boolean(),
  type: z.enum(['collection', 'view', 'timeseries']),
  /** From metadata; null when unknown. */
  documents: CountSchema.nullable(),
});
export type ImportTargetInfo = z.infer<typeof ImportTargetInfoSchema>;

export const ImportPreviewResponseSchema = z.object({
  previewId: z.uuid(),
  /** The file's first documents as they would be written, as Extended JSON. */
  documents: z
    .array(
      z.object({
        /** Its place in the file, from 1. */
        document: CountSchema,
        text: z.string().max(IMPORT_PREVIEW_TEXT_LENGTH),
        truncated: z.boolean(),
      }),
    )
    .max(IMPORT_PREVIEW_DOCUMENTS),
  faults: FaultsSchema,
  fatal: DataFaultSchema.nullable(),
  target: ImportTargetInfoSchema,
  /** The run changes stored documents: it needs the collection's name. */
  needsConfirmation: z.boolean(),
});
export type ImportPreviewResponse = z.infer<typeof ImportPreviewResponseSchema>;

export const ImportRunRequestSchema = z.strictObject({
  previewId: z.uuid(),
  /** The collection's name, typed by the user, when the preview asks for it. */
  confirmation: z.string().max(255).nullable(),
  /** Reads the whole file and writes nothing. The preview can still be run afterwards. */
  check: z.boolean(),
});
export type ImportRunRequest = z.infer<typeof ImportRunRequestSchema>;

export const ImportRunResponseSchema = z.object({ job: JobInfoSchema });
export type ImportRunResponse = z.infer<typeof ImportRunResponseSchema>;

/** What main asks a data host to read. The path is main's, from the Open dialog. */
export const ImportTaskInputSchema = z.strictObject({
  path: z.string().min(1).max(4_096),
  read: ImportReadSchema,
  /** Stops after this many documents of the file, good or bad. */
  limit: z.number().int().positive().nullable(),
  /** The first document that cannot be read ends the reading. */
  stopOnFault: z.boolean(),
});
export type ImportTaskInput = z.infer<typeof ImportTaskInputSchema>;

/** Always comes back, however the reading ended, so that the counts are true. */
export const ImportTaskSummarySchema = z.strictObject({
  /** Documents of the file reached, good or bad. */
  read: CountSchema,
  failed: CountSchema,
  /** The first that could not be read. */
  failures: FaultsSchema,
  /** The fault past which the file cannot be read, when there is one. */
  fatal: DataFaultSchema.nullable(),
  /** The reading ended at a document that could not be read, as asked. */
  stoppedAtFault: z.boolean(),
  /** Documents with no `_id`: running the file again would insert them again. */
  withoutId: CountSchema,
  bytes: CountSchema,
});
export type ImportTaskSummary = z.infer<typeof ImportTaskSummarySchema>;

export const ImportInspectTaskInputSchema = z.strictObject({
  path: z.string().min(1).max(4_096),
  format: z.enum(importFormats).nullable(),
  delimiter: z.enum(csvDelimiters).nullable(),
  header: z.boolean(),
  ownExport: z.boolean(),
});
export type ImportInspectTaskInput = z.infer<typeof ImportInspectTaskInputSchema>;

export const ImportInspectTaskSummarySchema = z.strictObject({
  format: z.enum(importFormats),
  encoding: z.enum(textEncodings).nullable(),
  csv: CsvInspectionSchema.nullable(),
  reading: ImportTaskSummarySchema,
});
export type ImportInspectTaskSummary = z.infer<typeof ImportInspectTaskSummarySchema>;
