// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH } from '../query/query';

/** How many documents a stage's preview shows. */
export const PIPELINE_PREVIEW_SIZE = 10;
/** With `sampleInput`, a preview reads only this many documents of the collection. */
export const PIPELINE_SAMPLE_INPUT = 1_000;

/**
 * The first documents a pipeline outputs, for the preview of its last
 * stage. The pipeline crosses as text and main parses it again. Previews
 * only read: a pipeline with `$out` or `$merge` is refused. Cancel with
 * `browse:cancel`.
 */
export const PipelinePreviewRequestSchema = z.strictObject({
  requestId: RequestIdSchema,
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
  /** The stages to run, as `[ { $stage: … }, … ]`; commented-out stages are left out. */
  pipeline: z.string().max(QUERY_TEXT_MAX_LENGTH),
  /** Read only the first documents of the collection, for a quick look at a large one. */
  sampleInput: z.boolean().default(false),
});
export type PipelinePreviewRequest = z.input<typeof PipelinePreviewRequestSchema>;

export const PipelinePreviewResponseSchema = z.object({
  /** Each document as canonical Extended JSON. */
  documents: z.array(z.string()).max(PIPELINE_PREVIEW_SIZE),
  /** Whether the pipeline outputs more documents than shown. */
  hasMore: z.boolean(),
  /** Fewer documents are shown because they are large. */
  truncatedBySize: z.boolean(),
});
export type PipelinePreviewResponse = z.infer<typeof PipelinePreviewResponseSchema>;
