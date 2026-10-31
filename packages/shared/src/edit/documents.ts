// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';

/**
 * The longest document text accepted. The server stores at most 16 MB of
 * BSON; as text, binary data grows by a third and indentation adds more.
 */
export const DOCUMENT_TEXT_MAX_LENGTH = 48 * 1024 * 1024;

const DocumentTextSchema = z.string().min(1).max(DOCUMENT_TEXT_MAX_LENGTH);

export const UpdateDocumentRequestSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
  /** The document as main sent it (canonical Extended JSON), which the user started from. */
  original: DocumentTextSchema,
  /**
   * The document as the user wants it, as Extended JSON or shell-style
   * literals. Main parses both texts itself and saves only the difference.
   */
  edited: DocumentTextSchema,
  /** The user confirmed a new `_id`: the document is copied under it and the old one deleted. */
  confirmIdChange: z.boolean().default(false),
});
export type UpdateDocumentRequest = z.input<typeof UpdateDocumentRequestSchema>;

/**
 * - `saved`: the changes were written.
 * - `unchanged`: there was nothing to write.
 * - `conflict`: the document changed since it was read; nothing was written.
 * - `gone`: the document no longer exists; nothing was written.
 */
export const updateOutcomes = ['saved', 'unchanged', 'conflict', 'gone'] as const;
export type UpdateOutcome = (typeof updateOutcomes)[number];

export const UpdateDocumentResponseSchema = z.object({ outcome: z.enum(updateOutcomes) });
export type UpdateDocumentResponse = z.infer<typeof UpdateDocumentResponseSchema>;
