// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { dumpCollectionTypes } from './dumps';
import { conflictModes, JobInfoSchema } from './jobs';

/*
 * Reading a dump back into a database. Main shows the Open dialog and keeps
 * the path: the renderer holds a source id, then a preview id. A dump comes
 * from anyone, so what it names is checked before anything is sent: system
 * databases and collections are never written, and options and indexes pass
 * an allowlist. What the preview lists is exactly what runs.
 */

export const restoreForms = ['archive', 'directory'] as const;
export type RestoreForm = (typeof restoreForms)[number];

/** The most collections one restore lists, so that a crafted dump stays bounded. */
export const MAX_RESTORE_COLLECTIONS = 10_000;
/** Names in a dump are text from a file: longer ones are cut before they go anywhere. */
export const MAX_DUMP_NAME_LENGTH = 1_024;
/** Collections a restore leaves out are listed up to this many, and counted past it. */
export const MAX_RESTORE_LEFT_OUT = 200;
/** A collection a restore stages its documents in, before it takes the target's place. */
export const RESTORE_STAGING_PATTERN = /^burrowly-restore-[0-9a-f]{8}-[0-9]+$/;

const CountSchema = z.number().int().nonnegative();
const DumpNameSchema = z.string().max(MAX_DUMP_NAME_LENGTH);

/** What a restore does with one collection of the dump. */
export const restoreActions = ['create', 'add', 'replace', 'keep'] as const;
export type RestoreAction = (typeof restoreActions)[number];

/**
 * What the preview points out about a collection. `ttl`: the server deletes
 * documents by date. `script`: the validator or a view's pipeline runs
 * JavaScript on the server.
 * `optionsLeftOut` and `indexesLeftOut`: parts of the metadata Burrowly does
 * not restore. `noMetadata`: documents with no options or indexes.
 * `dropsFirst`: a time-series collection cannot be staged, so Replace drops
 * it before writing. `typeClash`: the target is of another kind, so Add
 * leaves it as it is, and Replace drops it at the swap.
 */
export const restoreNotes = [
  'ttl',
  'script',
  'optionsLeftOut',
  'indexesLeftOut',
  'noMetadata',
  'dropsFirst',
  'typeClash',
] as const;
export type RestoreNote = (typeof restoreNotes)[number];

/** Why a namespace in the dump is never written. */
export const restoreLeftOutReasons = [
  'systemDatabase',
  'systemCollection',
  'oplog',
  'badName',
  'badMetadata',
  'unknownType',
  'duplicate',
] as const;
export type RestoreLeftOutReason = (typeof restoreLeftOutReasons)[number];

export const RestoreChooseRequestSchema = z.strictObject({ form: z.enum(restoreForms) });
export type RestoreChooseRequest = z.infer<typeof RestoreChooseRequestSchema>;

export const RestoreChooseResponseSchema = z.object({
  /** Null when the user closed the Open dialog. */
  source: z
    .object({
      sourceId: z.uuid(),
      /** The file or folder's name, without what holds it. */
      name: z.string().max(1_024),
      form: z.enum(restoreForms),
      /** The databases it holds that can be restored, to choose from. */
      databases: z.array(DumpNameSchema).max(MAX_RESTORE_COLLECTIONS),
    })
    .nullable(),
});
export type RestoreChooseResponse = z.infer<typeof RestoreChooseResponseSchema>;

export const RestorePreviewRequestSchema = z.strictObject({
  sourceId: z.uuid(),
  connectionId: z.uuid(),
  /** The database of the dump to read; null when it holds only one. */
  sourceDatabase: DatabaseNameSchema.nullable(),
  /** Where the collections go. */
  database: DatabaseNameSchema,
  /** One collection of the dump; null for all of them. */
  collection: CollectionNameSchema.nullable(),
  /** What happens to a document whose `_id` is already in a collection that is kept. */
  mode: z.enum(conflictModes),
  /** Each restored collection takes the place of the one of that name. */
  replace: z.boolean(),
  /** Needs the `bypassDocumentValidation` privilege on the server. */
  bypassValidation: z.boolean(),
});
export type RestorePreviewRequest = z.infer<typeof RestorePreviewRequestSchema>;

export const RestoreCollectionSchema = z.object({
  name: DumpNameSchema,
  type: z.enum(dumpCollectionTypes),
  action: z.enum(restoreActions),
  /** Whether the target database has a collection of this name. */
  exists: z.boolean(),
  /** The size of its documents in the dump; null when only reading would tell. */
  bytes: CountSchema.nullable(),
  /** Indexes to build, apart from `_id`. */
  indexes: CountSchema,
  notes: z.array(z.enum(restoreNotes)).max(restoreNotes.length),
  /** A view's source, for the preview to show. */
  viewOn: DumpNameSchema.nullable(),
});
export type RestoreCollection = z.infer<typeof RestoreCollectionSchema>;

export const RestorePreviewResponseSchema = z.object({
  previewId: z.uuid(),
  /** The databases the dump holds, to choose from. */
  databases: z.array(DumpNameSchema).max(MAX_RESTORE_COLLECTIONS),
  sourceDatabase: DumpNameSchema,
  collections: z.array(RestoreCollectionSchema).max(MAX_RESTORE_COLLECTIONS),
  /** Namespaces never written, and why; past the limit they are only counted. */
  leftOut: z
    .array(z.object({ name: DumpNameSchema, reason: z.enum(restoreLeftOutReasons) }))
    .max(MAX_RESTORE_LEFT_OUT),
  leftOutCount: CountSchema,
  /** Staging collections an earlier restore left behind. Running can remove them. */
  leftovers: z.array(CollectionNameSchema).max(MAX_RESTORE_COLLECTIONS),
  /** The run drops or changes stored data: it needs the name below typed. */
  needsConfirmation: z.boolean(),
  confirmationName: z.string().max(255),
});
export type RestorePreviewResponse = z.infer<typeof RestorePreviewResponseSchema>;

export const RestoreRunRequestSchema = z.strictObject({
  previewId: z.uuid(),
  /** The name the preview asks for, typed by the user. */
  confirmation: z.string().max(255).nullable(),
  /** Drops the staging collections the preview listed as left behind. */
  removeLeftovers: z.boolean(),
});
export type RestoreRunRequest = z.infer<typeof RestoreRunRequestSchema>;

export const RestoreRunResponseSchema = z.object({ job: JobInfoSchema });
export type RestoreRunResponse = z.infer<typeof RestoreRunResponseSchema>;

/** What main asks a data host to look at. The path is main's, from the Open dialog. */
export const RestoreInspectTaskInputSchema = z.strictObject({
  path: z.string().min(1).max(4_096),
  form: z.enum(restoreForms),
});
export type RestoreInspectTaskInput = z.infer<typeof RestoreInspectTaskInputSchema>;

/**
 * One namespace of a dump, as the files name it. Nothing here is checked:
 * main decides what may be written. The metadata has been parsed by the host
 * and comes as BSON, so that main reads bytes and never a file's text.
 */
export const DumpNamespaceSchema = z.strictObject({
  database: DumpNameSchema,
  collection: DumpNameSchema,
  /** The collection's metadata as one BSON document; null when the dump has none. */
  metadata: z.instanceof(Uint8Array).nullable(),
  /** The metadata could not be read. */
  badMetadata: z.boolean(),
  /** The collection that holds its documents: the buckets for time-series. Null for none. */
  data: DumpNameSchema.nullable(),
  /** A folder's data file, relative to the chosen folder. Null in an archive. */
  file: z.string().max(4_096).nullable(),
  /** The data file's size; null in an archive. */
  bytes: CountSchema.nullable(),
});
export type DumpNamespace = z.infer<typeof DumpNamespaceSchema>;

export const RestoreInspectTaskSummarySchema = z.strictObject({
  namespaces: z.array(DumpNamespaceSchema).max(MAX_RESTORE_COLLECTIONS),
  /** Files a dump holds that are never restored, such as `oplog.bson`. */
  others: z
    .array(z.strictObject({ name: DumpNameSchema, reason: z.enum(restoreLeftOutReasons) }))
    .max(MAX_RESTORE_LEFT_OUT),
  /** The archive's own size, or the sum of a folder's data files. */
  bytes: CountSchema,
});
export type RestoreInspectTaskSummary = z.infer<typeof RestoreInspectTaskSummarySchema>;

/** One collection's documents for a restore to read: a batch names one by its place here. */
export const RestoreSectionSchema = z.strictObject({
  database: DumpNameSchema,
  /** The collection in the dump that holds the documents. */
  collection: DumpNameSchema,
  /** A folder's data file, relative to the chosen folder. */
  file: z.string().max(4_096).nullable(),
});
export type RestoreSection = z.infer<typeof RestoreSectionSchema>;

export const RestoreTaskInputSchema = z.strictObject({
  path: z.string().min(1).max(4_096),
  form: z.enum(restoreForms),
  sections: z.array(RestoreSectionSchema).max(MAX_RESTORE_COLLECTIONS),
});
export type RestoreTaskInput = z.infer<typeof RestoreTaskInputSchema>;

export const RestoreTaskSummarySchema = z.strictObject({
  /** Documents sent, by section. */
  documents: z.array(CountSchema).max(MAX_RESTORE_COLLECTIONS),
  bytes: CountSchema,
});
export type RestoreTaskSummary = z.infer<typeof RestoreTaskSummarySchema>;
