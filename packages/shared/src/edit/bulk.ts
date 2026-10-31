// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH } from '../query/query';

export const bulkKinds = ['update', 'delete'] as const;
export type BulkKind = (typeof bulkKinds)[number];

/** How many documents a preview shows. */
export const BULK_SAMPLE_SIZE = 5;

/**
 * Asks what a bulk change would touch. Main parses the filter and update
 * and keeps them under the returned id: running the change takes only that
 * id, so what runs is exactly what was previewed.
 */
export const BulkPreviewRequestSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
  kind: z.enum(bulkKinds),
  /** The query bar's filter as typed; empty for every document. */
  filter: z.string().max(QUERY_TEXT_MAX_LENGTH),
  /** For updates: an update document (`{ $set: … }`) or a pipeline (`[…]`). */
  update: z.string().max(QUERY_TEXT_MAX_LENGTH).optional(),
});
export type BulkPreviewRequest = z.infer<typeof BulkPreviewRequestSchema>;

export const BulkPreviewResponseSchema = z.object({
  previewId: z.uuid(),
  /** How many documents the filter matches; null when counting took too long. */
  matched: z.number().int().nonnegative().nullable(),
  /** The collection's size from metadata; null when unknown. */
  total: z.number().int().nonnegative().nullable(),
  /** A few of the matching documents, as canonical Extended JSON. */
  samples: z.array(z.string()).max(BULK_SAMPLE_SIZE),
  /**
   * The change reaches every document (no filter, or it matches as many as
   * the collection holds), or how many it reaches is unknown. Running it then
   * needs the collection's name typed as confirmation.
   */
  wholeCollection: z.boolean(),
});
export type BulkPreviewResponse = z.infer<typeof BulkPreviewResponseSchema>;

export const BulkRunRequestSchema = z.strictObject({
  previewId: z.uuid(),
  /** Chosen by the renderer, so `edit:cancel` can stop the change. */
  requestId: RequestIdSchema,
  /** The collection's name, typed by the user, when the preview reached every document. */
  confirmation: z.string().max(255).optional(),
});
export type BulkRunRequest = z.infer<typeof BulkRunRequestSchema>;

export const BulkRunResponseSchema = z.object({
  matched: z.number().int().nonnegative(),
  /** Updated (for updates) or deleted (for deletes). */
  changed: z.number().int().nonnegative(),
});
export type BulkRunResponse = z.infer<typeof BulkRunResponseSchema>;

export const EditCancelRequestSchema = z.strictObject({ requestId: RequestIdSchema });
export type EditCancelRequest = z.infer<typeof EditCancelRequestSchema>;
