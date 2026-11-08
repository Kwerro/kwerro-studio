// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH } from '../query/query';

/** How a field is indexed: ascending, descending, or a special kind. */
export const indexKeyKinds = ['1', '-1', 'text', '2dsphere', '2d', 'hashed'] as const;
export type IndexKeyKind = (typeof indexKeyKinds)[number];

/** The most fields an index may have (the server's limit). */
export const MAX_INDEX_KEYS = 32;
/** expireAfterSeconds must lie between 0 and this (the server's limit). */
export const MAX_TTL_SECONDS = 2_147_483_647;

const IndexNameSchema = z.string().min(1).max(1_024);
const DocumentTextSchema = z.string().max(QUERY_TEXT_MAX_LENGTH);

export const IndexKeySchema = z.strictObject({
  /** A dotted path, or `$**` / `path.$**` for a wildcard index. */
  field: z.string().min(1).max(1_024),
  kind: z.enum(indexKeyKinds),
});
export type IndexKey = z.infer<typeof IndexKeySchema>;

/**
 * An index as the index dialog builds it. Documents (a partial filter, a
 * collation, a wildcard projection, text weights) are literal text in the
 * query grammar, parsed again in main.
 */
export const IndexSpecSchema = z.strictObject({
  keys: z.array(IndexKeySchema).min(1).max(MAX_INDEX_KEYS),
  name: IndexNameSchema.optional(),
  unique: z.boolean().optional(),
  sparse: z.boolean().optional(),
  hidden: z.boolean().optional(),
  expireAfterSeconds: z.number().int().min(0).max(MAX_TTL_SECONDS).optional(),
  partialFilterExpression: DocumentTextSchema.optional(),
  collation: DocumentTextSchema.optional(),
  wildcardProjection: DocumentTextSchema.optional(),
  weights: DocumentTextSchema.optional(),
  defaultLanguage: z.string().min(1).max(64).optional(),
});
export type IndexSpec = z.infer<typeof IndexSpecSchema>;

/** One change to a collection's indexes. Drops, hides and TTL changes name an index that exists. */
export const IndexChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create'), spec: IndexSpecSchema }),
  z.strictObject({ kind: z.literal('drop'), name: IndexNameSchema }),
  z.strictObject({ kind: z.literal('hide'), name: IndexNameSchema }),
  z.strictObject({ kind: z.literal('unhide'), name: IndexNameSchema }),
  z.strictObject({
    kind: z.literal('ttl'),
    name: IndexNameSchema,
    seconds: z.number().int().min(0).max(MAX_TTL_SECONDS),
  }),
]);
export type IndexChange = z.infer<typeof IndexChangeSchema>;

/**
 * Asks what an index change would do. Changes nothing, and is refused on
 * read-only connections. Main keeps what it read under the returned id:
 * running takes only that id, so exactly what was previewed runs, once.
 */
export const IndexPreviewRequestSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
  change: IndexChangeSchema,
});
export type IndexPreviewRequest = z.infer<typeof IndexPreviewRequestSchema>;

export const indexNotes = [
  /** Building reads every document; on a large collection it takes a while. Stop aborts it. */
  'indexBuild',
  /** An index of this name, or with these keys, already exists: the server keeps it or refuses. */
  'indexExists',
  /** A unique index fails to build if documents already repeat a value. */
  'uniqueMayFail',
  /** Dropping cannot be undone; queries that used it may become slow. */
  'noUndo',
  /** Dropping a unique index lets duplicates in. */
  'dropsUnique',
  /** A shorter TTL can delete many documents at once. */
  'ttlShorter',
  /** The index has no TTL yet: documents older than the TTL start to be deleted (needs MongoDB 5.1). */
  'ttlAdded',
  /** A hidden index is still kept up to date; the planner just does not use it. */
  'hiddenKept',
] as const;
export type IndexNote = (typeof indexNotes)[number];

export const IndexPreviewResponseSchema = z.object({
  previewId: z.uuid(),
  kind: z.enum(['create', 'drop', 'hide', 'unhide', 'ttl']),
  /** The index's name: given, or the server's default. */
  name: IndexNameSchema,
  /** The same change as Script mode writes it, to read or copy. */
  statement: z.string().max(QUERY_TEXT_MAX_LENGTH * 2),
  /** The collection's documents, from metadata: what a build reads. */
  documents: z.number().int().nonnegative().nullable(),
  /** For a TTL change: the seconds before (null: none) and after. */
  ttl: z
    .object({ from: z.number().int().nonnegative().nullable(), to: z.number().int() })
    .optional(),
  notes: z.array(z.enum(indexNotes)).max(indexNotes.length),
  /** Dropping is confirmed by typing the index's name; the rest by a click. */
  confirm: z.discriminatedUnion('by', [
    z.object({ by: z.literal('click') }),
    z.object({ by: z.literal('name'), name: IndexNameSchema }),
  ]),
});
export type IndexPreviewResponse = z.infer<typeof IndexPreviewResponseSchema>;

/** Runs a previewed change; Stop is `edit:cancel` with the same request id. */
export const IndexRunRequestSchema = z.strictObject({
  previewId: z.uuid(),
  requestId: RequestIdSchema,
  confirmation: IndexNameSchema.optional(),
});
export type IndexRunRequest = z.infer<typeof IndexRunRequestSchema>;

export const IndexRunResponseSchema = z.object({
  name: IndexNameSchema,
  change: z.enum(['created', 'dropped', 'hidden', 'unhidden', 'ttlChanged']),
});
export type IndexRunResponse = z.infer<typeof IndexRunResponseSchema>;
