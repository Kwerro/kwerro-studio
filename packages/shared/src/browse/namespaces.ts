// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/** MongoDB limits database names to 64 bytes and full namespaces to 255. */
export const DatabaseNameSchema = z.string().min(1).max(64);
export const CollectionNameSchema = z.string().min(1).max(255);

export const ListDatabasesRequestSchema = z.strictObject({ connectionId: z.uuid() });
export type ListDatabasesRequest = z.infer<typeof ListDatabasesRequestSchema>;

export const DatabaseInfoSchema = z.object({
  name: DatabaseNameSchema,
  /** Absent when the server only reports names (e.g. limited privileges). */
  sizeOnDisk: z.number().nonnegative().optional(),
  empty: z.boolean().optional(),
});
export type DatabaseInfo = z.infer<typeof DatabaseInfoSchema>;

export const ListDatabasesResponseSchema = z.object({ databases: z.array(DatabaseInfoSchema) });
export type ListDatabasesResponse = z.infer<typeof ListDatabasesResponseSchema>;

export const ListCollectionsRequestSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
});
export type ListCollectionsRequest = z.infer<typeof ListCollectionsRequestSchema>;

export const collectionTypes = ['collection', 'view', 'timeseries'] as const;
export type CollectionType = (typeof collectionTypes)[number];

export const CollectionInfoSchema = z.object({
  name: CollectionNameSchema,
  type: z.enum(collectionTypes),
});
export type CollectionInfo = z.infer<typeof CollectionInfoSchema>;

export const ListCollectionsResponseSchema = z.object({
  collections: z.array(CollectionInfoSchema),
});
export type ListCollectionsResponse = z.infer<typeof ListCollectionsResponseSchema>;
