// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import {
  CollectionRefSchema,
  HISTORY_PER_COLLECTION,
  SAVED_PER_COLLECTION,
  SavedNameSchema,
} from '../query/history';
import { QUERY_TEXT_MAX_LENGTH } from '../query/query';

/*
 * Pipeline history and saved pipelines, kept in `pipelines.json` apart from
 * queries. The same limits apply: 50 runs per collection, 1,000 in all,
 * 200 saved per collection.
 */

/**
 * A pipeline as raw text, as the user wrote it: stages that are off stay in
 * it, commented out. Longer pipelines run but are not kept in history.
 */
export const PipelineTextSchema = z
  .string()
  .max(QUERY_TEXT_MAX_LENGTH)
  .refine((text) => text.trim() !== '', 'A pipeline cannot be empty.');

export const PipelineHistoryEntrySchema = CollectionRefSchema.extend({
  id: z.uuid(),
  ranAt: z.iso.datetime(),
  pipeline: PipelineTextSchema,
});
export type PipelineHistoryEntry = z.infer<typeof PipelineHistoryEntrySchema>;

export const PipelineHistoryListResponseSchema = z.object({
  /** Newest first. */
  entries: z.array(PipelineHistoryEntrySchema).max(HISTORY_PER_COLLECTION),
});
export type PipelineHistoryListResponse = z.infer<typeof PipelineHistoryListResponseSchema>;

export const SavedPipelineSchema = CollectionRefSchema.extend({
  id: z.uuid(),
  name: SavedNameSchema,
  savedAt: z.iso.datetime(),
  pipeline: PipelineTextSchema,
});
export type SavedPipeline = z.infer<typeof SavedPipelineSchema>;

export const SavedPipelineListResponseSchema = z.object({
  /** By name. */
  pipelines: z.array(SavedPipelineSchema).max(SAVED_PER_COLLECTION),
});
export type SavedPipelineListResponse = z.infer<typeof SavedPipelineListResponseSchema>;

export const SavePipelineRequestSchema = CollectionRefSchema.extend({
  /** Renames or replaces this saved pipeline; without it, one of the same name is replaced. */
  id: z.uuid().optional(),
  name: SavedNameSchema,
  pipeline: PipelineTextSchema,
});
export type SavePipelineRequest = z.infer<typeof SavePipelineRequestSchema>;
