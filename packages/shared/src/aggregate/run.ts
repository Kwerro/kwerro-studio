// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { MAX_PAGE_SIZE, RequestIdSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH, ScriptTextSchema } from '../query/query';
import { PipelineTextSchema } from './library';

const PipelineShape = {
  requestId: RequestIdSchema,
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
  /** The stages to run, as `[ { $stage: … }, … ]`; commented-out stages are left out. */
  pipeline: z.string().max(QUERY_TEXT_MAX_LENGTH),
  /**
   * A Script-mode `aggregate([…], options)` or `db.aggregate([…])`, as
   * written. When present, main parses it again and runs its pipeline,
   * options and scope, ignoring `pipeline`; history goes to queries.json.
   */
  script: ScriptTextSchema,
};

/**
 * One page of what a whole pipeline outputs. Each page runs the pipeline
 * again with `$skip` and `$limit` after it. Only reads: a pipeline with
 * `$out` or `$merge` is refused. Cancel with `browse:cancel`.
 */
export const PipelineRunRequestSchema = z.strictObject({
  ...PipelineShape,
  skip: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  limit: z.number().int().min(1).max(MAX_PAGE_SIZE),
  /**
   * The pipeline as the user wrote it (stages that are off commented out),
   * kept in the collection's history once this page is read, unless the
   * connection does not remember history. Sent with the first page only.
   */
  recordHistory: PipelineTextSchema.optional(),
});
export type PipelineRunRequest = z.infer<typeof PipelineRunRequestSchema>;

export const PipelineRunResponseSchema = z.object({
  /** Each document as canonical Extended JSON. */
  documents: z.array(z.string()).max(MAX_PAGE_SIZE),
  /** Whether documents follow this page. */
  hasMore: z.boolean(),
  /** The page stopped early because its documents were large; the next page starts after them. */
  truncatedBySize: z.boolean(),
});
export type PipelineRunResponse = z.infer<typeof PipelineRunResponseSchema>;

/** How many documents a whole pipeline outputs, with a short time limit. */
export const PipelineCountRequestSchema = z.strictObject(PipelineShape);
export type PipelineCountRequest = z.infer<typeof PipelineCountRequestSchema>;

export const PipelineCountResponseSchema = z.object({
  /** Null when counting took too long. */
  count: z.number().int().nonnegative().nullable(),
});
export type PipelineCountResponse = z.infer<typeof PipelineCountResponseSchema>;
