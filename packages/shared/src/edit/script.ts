// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH } from '../query/query';
import { BULK_SAMPLE_SIZE } from './bulk';

/** How many inserted or upserted ids a write's summary lists. */
export const SCRIPT_WRITE_MAX_IDS = 100;

/**
 * Asks what a Script-mode write would do (`insertMany(…)`, `drop()`, …).
 * Changes nothing, and is refused on read-only connections. Main parses
 * the statement again and keeps what it read under the returned id:
 * running takes only that id, so exactly what was previewed runs, once.
 */
export const ScriptWritePreviewRequestSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  /** The tab's collection: what a bare `insertOne(…)` writes to. */
  collection: CollectionNameSchema,
  statement: z.string().min(1).max(QUERY_TEXT_MAX_LENGTH),
});
export type ScriptWritePreviewRequest = z.infer<typeof ScriptWritePreviewRequestSchema>;

/** What a preview says about a write, each with a count or a name where it has one. */
export const scriptWriteFacts = [
  /** Documents it inserts. */
  'inserts',
  /** Documents the filter matches (null: counting took too long). */
  'matches',
  /** For a write to one document: 1 when at least one matches (the first is changed), else 0. */
  'matchesFirst',
  /** The collection's documents, from metadata. */
  'total',
  /** With upsert: it inserts a document when none matches. */
  'mayInsert',
  /** A bulkWrite's operations of one kind (`name`), and how many. */
  'operations',
  /** An index it builds (`name`). */
  'createsIndex',
  /** An index of that name already exists (`name`): the same one is left as it is, another is refused. */
  'indexExists',
  /** An index it drops (`name`). */
  'dropsIndex',
  /** An index it hides from the query planner, or shows again (`name`). */
  'hidesIndex',
  'unhidesIndex',
  /** A collection or view it creates (`name`), and the collection a view reads (`viewOn`, `name`). */
  'createsCollection',
  'createsView',
  'viewOn',
  /** A collection of that name already exists (`name`): the server refuses unless it is the same. */
  'collectionExists',
  /** The collection's new name (`name`). */
  'renamesTo',
  /** With dropTarget: the existing collection that is dropped first (`name`, with its documents in `count`). */
  'dropsTarget',
  /** The collection it checks (`name`). */
  'validates',
  /** The collection it drops (`name`), and the database (`name`) with its collections (`count`). */
  'dropsCollection',
  'dropsDatabase',
  'collections',
  /** The profiler's level now (`count`, null when unknown), and the level it sets (`count`). */
  'profilingFrom',
  'profilingTo',
  /** The operation it stops: what it is and where (`name`), never logged; unknown without the right to see it. */
  'killsOp',
  /** An Atlas Search index it creates, changes or drops (`name`). */
  'createsSearchIndex',
  'updatesSearchIndex',
  'dropsSearchIndex',
] as const;
export type ScriptWriteFact = (typeof scriptWriteFacts)[number];

/** Notes on how a write runs, shown in its confirmation. */
export const scriptWriteNotes = [
  /** In order: it stops at the first error, keeping what it did before. */
  'ordered',
  /** Not in order: it carries on past errors and reports them. */
  'unordered',
  /** It reaches every document of the collection (or how many is unknown). */
  'everyDocument',
  /** An index build reads every document; it may take a while, and can be stopped. */
  'indexBuild',
  /** Atlas builds and drops search indexes in the background, after the command returns. */
  'searchAsync',
  /** It can block the collection while it runs. */
  'locks',
  /** Script writes cannot be undone. */
  'noUndo',
] as const;
export type ScriptWriteNote = (typeof scriptWriteNotes)[number];

export const ScriptWritePreviewResponseSchema = z.object({
  previewId: z.uuid(),
  /** The operation as main read it: a deprecated write shows the method it runs as. */
  operation: z.string().max(64),
  /** Where it writes; no collection for a database's own writes. */
  target: z.object({
    database: DatabaseNameSchema,
    collection: CollectionNameSchema.optional(),
  }),
  facts: z.array(
    z.object({
      fact: z.enum(scriptWriteFacts),
      count: z.number().int().nonnegative().nullable().optional(),
      name: z.string().max(255).optional(),
    }),
  ),
  /** A few documents it would change, as canonical Extended JSON. */
  samples: z.array(z.string()).max(BULK_SAMPLE_SIZE),
  notes: z.array(z.enum(scriptWriteNotes)),
  /**
   * How running it is confirmed: a click, or by typing a name (the
   * collection's or the database's), for writes that drop or reach every
   * document.
   */
  confirm: z.discriminatedUnion('by', [
    z.object({ by: z.literal('click') }),
    z.object({
      by: z.literal('name'),
      name: z.string().max(255),
      of: z.enum(['collection', 'database']),
    }),
  ]),
});
export type ScriptWritePreviewResponse = z.infer<typeof ScriptWritePreviewResponseSchema>;

export const ScriptWriteRunRequestSchema = z.strictObject({
  previewId: z.uuid(),
  /** Chosen by the renderer, so `edit:cancel` can stop the write. */
  requestId: RequestIdSchema,
  /** The name the preview asked for, typed by the user. */
  confirmation: z.string().max(255).optional(),
});
export type ScriptWriteRunRequest = z.infer<typeof ScriptWriteRunRequestSchema>;

/** What a write changed, by kind. */
export const scriptWriteCounts = [
  'inserted',
  'matched',
  'modified',
  'deleted',
  'upserted',
] as const;
export type ScriptWriteCount = (typeof scriptWriteCounts)[number];

export const ScriptWriteRunResponseSchema = z.object({
  operation: z.string().max(64),
  target: ScriptWritePreviewResponseSchema.shape.target,
  counts: z.partialRecord(z.enum(scriptWriteCounts), z.number().int().nonnegative()),
  /** Inserted or upserted ids, as canonical Extended JSON, at most SCRIPT_WRITE_MAX_IDS. */
  ids: z.array(z.string()).max(SCRIPT_WRITE_MAX_IDS),
  /** More ids than are listed. */
  moreIds: z.boolean(),
  /**
   * For `findOneAnd…`: the document it returned, as canonical Extended
   * JSON (null when none matched), as it was before the change or after.
   */
  returned: z
    .object({ document: z.string().nullable(), when: z.enum(['before', 'after']) })
    .optional(),
  /** For index writes: each index and what happened to it. */
  indexes: z
    .array(
      z.object({
        name: z.string().max(1024),
        change: z.enum(['created', 'dropped', 'hidden', 'unhidden', 'updated']),
      }),
    )
    .optional(),
  /** For collection, view, database and operation writes: what happened to each. */
  objects: z
    .array(
      z.object({
        kind: z.enum(['collection', 'view', 'database', 'operation']),
        name: z.string().max(1024),
        change: z.enum(['created', 'dropped', 'renamed', 'killed']),
        /** A renamed collection's new name. */
        to: z.string().max(1024).optional(),
      }),
    )
    .optional(),
  /** For validate: whether the collection is valid, and the server's report as canonical Extended JSON. */
  report: z.object({ valid: z.boolean(), document: z.string() }).optional(),
  /** For setProfilingLevel: the level before and after. */
  profiling: z.object({ was: z.number().int().nullable(), now: z.number().int() }).optional(),
});
export type ScriptWriteRunResponse = z.infer<typeof ScriptWriteRunResponseSchema>;
