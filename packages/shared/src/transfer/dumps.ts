// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { JobInfoSchema } from './jobs';

/*
 * Writing a database or a collection to files mongorestore can read. Main
 * shows the Save dialog and keeps the path. A dump only reads, so it runs on
 * read-only connections too.
 */

/** A folder with a file or two per collection, or one file for it all. */
export const dumpForms = ['directory', 'archive'] as const;
export type DumpForm = (typeof dumpForms)[number];

/** What a dump's metadata can describe. */
export const dumpCollectionTypes = ['collection', 'view', 'timeseries'] as const;
export type DumpCollectionType = (typeof dumpCollectionTypes)[number];

/** Restore never writes to these, so a dump of them could not come back. */
export const SYSTEM_DATABASES: readonly string[] = ['admin', 'config', 'local'];
export const SYSTEM_COLLECTION_PREFIX = 'system.';

export const MAX_DUMP_COLLECTIONS = 100_000;
const MAX_METADATA_LENGTH = 16 * 1024 * 1024;

export const DumpRequestSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  /** Null for the whole database. */
  collection: CollectionNameSchema.nullable(),
  form: z.enum(dumpForms),
  gzip: z.boolean(),
});
export type DumpRequest = z.infer<typeof DumpRequestSchema>;

export const DumpResponseSchema = z.object({
  /** Where the dump goes when it ends well; null when the user closed the Save dialog. */
  path: z.string().max(4096).nullable(),
  job: JobInfoSchema.nullable(),
});
export type DumpResponse = z.infer<typeof DumpResponseSchema>;

/** What main asks a data host to write. The path is main's, from the Save dialog. */
export const DumpTaskInputSchema = z.strictObject({
  path: z.string().min(1).max(4_096),
  form: z.enum(dumpForms),
  gzip: z.boolean(),
  database: DatabaseNameSchema,
  serverVersion: z.string().max(64),
  toolVersion: z.string().max(64),
  /** What restoring needs to know of each collection, in order. */
  metadata: z
    .array(
      z.strictObject({
        collection: CollectionNameSchema,
        type: z.enum(dumpCollectionTypes),
        text: z.string().max(MAX_METADATA_LENGTH),
      }),
    )
    .max(MAX_DUMP_COLLECTIONS),
  /** The collections with documents to write. A batch names one by its place here. */
  sections: z.array(CollectionNameSchema).max(MAX_DUMP_COLLECTIONS),
});
export type DumpTaskInput = z.infer<typeof DumpTaskInputSchema>;

export const DumpTaskSummarySchema = z.strictObject({
  documents: z.number().int().nonnegative(),
});
export type DumpTaskSummary = z.infer<typeof DumpTaskSummarySchema>;
