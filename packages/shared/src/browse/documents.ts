// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { QueryTextSchema } from '../query/history';
import { CountQuerySchema, FindQuerySchema } from '../query/query';
import { CollectionNameSchema, DatabaseNameSchema, collectionTypes } from './namespaces';

/** The most documents one page may hold. */
export const MAX_PAGE_SIZE = 1_000;
export const pageSizes = [25, 50, 100, 250, 500, 1_000] as const;

/** Chosen by the renderer; lets it cancel the request it started. */
export const RequestIdSchema = z.uuid();

export const sortDirections = [1, -1] as const;
export type SortDirection = (typeof sortDirections)[number];

/**
 * Sort as ordered `[field, direction]` pairs. Not an object: JavaScript puts
 * integer-like keys first, which would silently change the sort order.
 */
export const SortSchema = z
  .array(
    z.tuple([
      z
        .string()
        .min(1)
        .max(1_024)
        .refine((field) => !field.startsWith('$'), 'Sort fields cannot start with $'),
      z.union([z.literal(1), z.literal(-1)]),
    ]),
  )
  .max(32)
  .refine(
    (pairs) => new Set(pairs.map(([field]) => field)).size === pairs.length,
    'Each field may appear once',
  );
export type Sort = z.infer<typeof SortSchema>;

const NamespaceRequestShape = {
  requestId: RequestIdSchema,
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
};

export const FindDocumentsRequestSchema = z.strictObject({
  ...NamespaceRequestShape,
  sort: SortSchema,
  skip: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  limit: z.number().int().min(1).max(MAX_PAGE_SIZE),
  /** The query bar's filter and projection; absent when browsing the whole collection. */
  query: FindQuerySchema.optional(),
  /**
   * The query as the user wrote it, kept in the collection's history once
   * this page is read (unless the connection does not remember history).
   * Sent with the first page of a run only.
   */
  recordHistory: QueryTextSchema.optional(),
});
export type FindDocumentsRequest = z.infer<typeof FindDocumentsRequestSchema>;

export const FindDocumentsResponseSchema = z.object({
  /** Each document as canonical Extended JSON, so every BSON type survives the trip. */
  documents: z.array(z.string()).max(MAX_PAGE_SIZE),
  /** Whether documents follow this page. */
  hasMore: z.boolean(),
  /** The page stopped early because its documents were large; the next page starts after them. */
  truncatedBySize: z.boolean(),
});
export type FindDocumentsResponse = z.infer<typeof FindDocumentsResponseSchema>;

export const CountDocumentsRequestSchema = z.strictObject({
  ...NamespaceRequestShape,
  /** Views and time-series collections have no metadata count, so they are counted. */
  type: z.enum(collectionTypes),
  /** Count only what the query bar selects; absent for the whole collection. */
  query: CountQuerySchema.optional(),
});
export type CountDocumentsRequest = z.infer<typeof CountDocumentsRequestSchema>;

export const CountDocumentsResponseSchema = z.object({
  /** Null when counting took too long. */
  count: z.number().int().nonnegative().nullable(),
  /** From collection metadata: fast, but may be slightly off. */
  estimated: z.boolean(),
});
export type CountDocumentsResponse = z.infer<typeof CountDocumentsResponseSchema>;

export const CancelRequestSchema = z.strictObject({ requestId: RequestIdSchema });
export type CancelRequest = z.infer<typeof CancelRequestSchema>;

export const CancelResponseSchema = z.object({ cancelled: z.boolean() });
export type CancelResponse = z.infer<typeof CancelResponseSchema>;
