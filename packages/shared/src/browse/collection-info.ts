// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from './documents';
import { CollectionNameSchema, DatabaseNameSchema, collectionTypes } from './namespaces';

const NamespaceShape = {
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
};

/** Canonical Extended JSON of a server document (a filter, a pipeline, options). */
const EJsonTextSchema = z.string();
const bytes = z.number().nonnegative();

export const CollectionStatsRequestSchema = z.strictObject({
  requestId: RequestIdSchema,
  ...NamespaceShape,
});
export type CollectionStatsRequest = z.infer<typeof CollectionStatsRequestSchema>;

/** Storage statistics from `$collStats`, in bytes. */
export const StorageStatsSchema = z.object({
  count: z.number().int().nonnegative(),
  size: bytes,
  avgObjSize: bytes,
  storageSize: bytes,
  /** Space the storage engine could give back, where it reports it. */
  freeStorageSize: bytes.optional(),
  totalIndexSize: bytes,
  totalSize: bytes,
  nindexes: z.number().int().nonnegative(),
  indexSizes: z.record(z.string(), bytes),
  capped: z.boolean(),
  /** Capped collections: the most documents and bytes they keep. */
  max: z.number().nonnegative().optional(),
  maxSize: bytes.optional(),
});
export type StorageStats = z.infer<typeof StorageStatsSchema>;

export const CollectionStatsResponseSchema = z.object({
  /** Totals; for a sharded collection, summed over its shards. */
  stats: StorageStatsSchema,
  /** One entry per shard for sharded collections; empty otherwise. */
  shards: z.array(z.object({ shard: z.string(), stats: StorageStatsSchema })),
});
export type CollectionStatsResponse = z.infer<typeof CollectionStatsResponseSchema>;

export const ListIndexesRequestSchema = z.strictObject(NamespaceShape);
export type ListIndexesRequest = z.infer<typeof ListIndexesRequestSchema>;

export const IndexInfoSchema = z.object({
  name: z.string(),
  /** Key fields in order, with their kind: "1", "-1", "text", "2dsphere", "hashed"... */
  key: z.array(z.tuple([z.string(), z.string()])),
  unique: z.boolean(),
  sparse: z.boolean(),
  hidden: z.boolean(),
  /** TTL indexes: seconds after which documents expire. */
  expireAfterSeconds: z.number().optional(),
  /** Partial indexes: the filter documents must match. */
  partialFilterExpression: EJsonTextSchema.optional(),
  /** Every other option (collation, weights, wildcard projection...), if any. */
  otherOptions: EJsonTextSchema.optional(),
  /** Operations that used the index since `since`, when the user may read usage. */
  usage: z.object({ ops: z.number().nonnegative(), since: z.iso.datetime() }).optional(),
});
export type IndexInfo = z.infer<typeof IndexInfoSchema>;

export const ListIndexesResponseSchema = z.object({
  indexes: z.array(IndexInfoSchema),
  /** False when `$indexStats` was refused, e.g. for lack of privilege. */
  usageAvailable: z.boolean(),
});
export type ListIndexesResponse = z.infer<typeof ListIndexesResponseSchema>;

export const CollectionOptionsRequestSchema = z.strictObject(NamespaceShape);
export type CollectionOptionsRequest = z.infer<typeof CollectionOptionsRequestSchema>;

export const validationLevels = ['off', 'strict', 'moderate'] as const;
export const validationActions = ['error', 'warn', 'errorAndLog'] as const;

export const CollectionOptionsResponseSchema = z.object({
  type: z.enum(collectionTypes),
  /** Other creation options (capped size, collation, time series...), as canonical Extended JSON. */
  options: EJsonTextSchema,
  validator: EJsonTextSchema.optional(),
  validationLevel: z.enum(validationLevels).optional(),
  validationAction: z.enum(validationActions).optional(),
  /** Views: the source collection and the pipeline applied to it. */
  viewOn: z.string().optional(),
  pipeline: EJsonTextSchema.optional(),
});
export type CollectionOptionsResponse = z.infer<typeof CollectionOptionsResponseSchema>;
