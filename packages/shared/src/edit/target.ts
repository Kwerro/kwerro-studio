// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema, collectionTypes } from '../browse/namespaces';

export const EditTargetRequestSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
});
export type EditTargetRequest = z.infer<typeof EditTargetRequestSchema>;

/**
 * What the server allows on a collection, so the renderer can turn off the
 * edit actions it would refuse. Whether the connection is read-only comes
 * from its profile; main checks it again before every write.
 */
export const EditTargetResponseSchema = z.object({
  type: z.enum(collectionTypes),
  /** Capped collections keep documents at their size and refuse some deletes. */
  capped: z.boolean(),
  /**
   * The fields of the shard key, in order; empty when the collection is not
   * sharded, null when the user may not read the sharding metadata.
   */
  shardKey: z.array(z.string()).nullable(),
  /**
   * Whether documents can be edited in place: compare-and-set saves need
   * `$getField`, which arrived with MongoDB 5.0. Inserts and deletes work on
   * any server.
   */
  documentEdits: z.boolean(),
});
export type EditTargetResponse = z.infer<typeof EditTargetResponseSchema>;
