// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH, QuerySchema } from './query';

/** Queries longer than this (in characters of JSON) are run but not kept in history. */
export const HISTORY_ENTRY_MAX_LENGTH = 16_384;
/** Runs kept for each collection; the oldest go first. */
export const HISTORY_PER_COLLECTION = 50;
/** Runs kept across all connections. */
export const HISTORY_TOTAL = 1_000;
/** Saved queries allowed for each collection. */
export const SAVED_PER_COLLECTION = 200;
export const SAVED_NAME_MAX_LENGTH = 100;

/**
 * A query as the user wrote it, in the editor mode it was written in: the
 * Fields mode parts, or one statement of a script.
 */
export const QueryTextSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('fields'), query: QuerySchema }),
  z.strictObject({
    mode: z.literal('script'),
    script: z.string().trim().min(1).max(QUERY_TEXT_MAX_LENGTH),
  }),
]);
export type QueryText = z.infer<typeof QueryTextSchema>;

/** The collection a query ran on, or was saved for. */
export const CollectionRefSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
});
export type CollectionRef = z.infer<typeof CollectionRefSchema>;

export const HistoryEntrySchema = CollectionRefSchema.extend({
  id: z.uuid(),
  ranAt: z.iso.datetime(),
  query: QueryTextSchema,
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export const SavedNameSchema = z.string().trim().min(1).max(SAVED_NAME_MAX_LENGTH);

export const SavedQuerySchema = CollectionRefSchema.extend({
  id: z.uuid(),
  name: SavedNameSchema,
  savedAt: z.iso.datetime(),
  query: QueryTextSchema,
});
export type SavedQuery = z.infer<typeof SavedQuerySchema>;

export const HistoryListResponseSchema = z.object({
  /** Newest first. */
  entries: z.array(HistoryEntrySchema).max(HISTORY_PER_COLLECTION),
});
export type HistoryListResponse = z.infer<typeof HistoryListResponseSchema>;

export const HistoryDeleteRequestSchema = CollectionRefSchema.extend({
  /** One entry; without it, the collection's whole history. */
  id: z.uuid().optional(),
});
export type HistoryDeleteRequest = z.infer<typeof HistoryDeleteRequestSchema>;

export const DeletedCountSchema = z.object({ deleted: z.number().int().nonnegative() });

export const SavedListResponseSchema = z.object({
  /** By name. */
  queries: z.array(SavedQuerySchema).max(SAVED_PER_COLLECTION),
});
export type SavedListResponse = z.infer<typeof SavedListResponseSchema>;

export const SaveQueryRequestSchema = CollectionRefSchema.extend({
  /** Renames or replaces this saved query; without it, a query of the same name is replaced. */
  id: z.uuid().optional(),
  name: SavedNameSchema,
  query: QueryTextSchema,
});
export type SaveQueryRequest = z.infer<typeof SaveQueryRequestSchema>;

export const SavedDeleteRequestSchema = z.strictObject({ id: z.uuid() });
export type SavedDeleteRequest = z.infer<typeof SavedDeleteRequestSchema>;
