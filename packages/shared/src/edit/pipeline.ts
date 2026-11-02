// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH, ScriptTextSchema } from '../query/query';

export const pipelineWriteStages = ['$out', '$merge'] as const;
export type PipelineWriteStage = (typeof pipelineWriteStages)[number];

/**
 * Asks what a pipeline that writes ($out or $merge, as its last stage)
 * would do. Changes nothing. Main parses the pipeline and keeps it under
 * the returned id: running takes only that id, so what runs is exactly
 * what was previewed.
 */
export const PipelineWritePreviewRequestSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
  /** The stages to run, as `[ { $stage: … }, … ]`; commented-out stages are left out. */
  pipeline: z.string().max(QUERY_TEXT_MAX_LENGTH),
  /**
   * A Script-mode `db.collection.aggregate([…], options)`, as written. When
   * present, main parses it again and previews its pipeline and options,
   * ignoring `pipeline`.
   */
  script: ScriptTextSchema,
});
export type PipelineWritePreviewRequest = z.infer<typeof PipelineWritePreviewRequestSchema>;

export const PipelineWritePreviewResponseSchema = z.object({
  previewId: z.uuid(),
  operator: z.enum(pipelineWriteStages),
  /** Where the pipeline writes. */
  target: z.object({ database: DatabaseNameSchema, collection: CollectionNameSchema }),
  /** Whether the target collection exists now. */
  targetExists: z.boolean(),
  /** Its documents now, from metadata; null when unknown or it does not exist. */
  targetCount: z.number().int().nonnegative().nullable(),
  /** How many documents the stages before the write output; null when counting took too long. */
  output: z.number().int().nonnegative().nullable(),
  /**
   * `$out` replaces the existing target, documents and all. Running then
   * needs the target collection's name typed as confirmation.
   */
  replaces: z.boolean(),
});
export type PipelineWritePreviewResponse = z.infer<typeof PipelineWritePreviewResponseSchema>;

export const PipelineWriteRunRequestSchema = z.strictObject({
  previewId: z.uuid(),
  /** Chosen by the renderer, so `edit:cancel` can stop the run. */
  requestId: RequestIdSchema,
  /** The target collection's name, typed by the user, when the preview replaces it. */
  confirmation: z.string().max(255).optional(),
});
export type PipelineWriteRunRequest = z.infer<typeof PipelineWriteRunRequestSchema>;

export const PipelineWriteRunResponseSchema = z.object({
  target: z.object({ database: DatabaseNameSchema, collection: CollectionNameSchema }),
  /** The target's documents afterwards, from metadata; null when unknown. */
  targetCount: z.number().int().nonnegative().nullable(),
});
export type PipelineWriteRunResponse = z.infer<typeof PipelineWriteRunResponseSchema>;
