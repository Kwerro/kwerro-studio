// SPDX-License-Identifier: GPL-3.0-or-later

import {
  PipelineHistoryEntrySchema,
  QUERY_TEXT_MAX_LENGTH,
  SavedPipelineSchema,
  type CollectionRef,
  type HistoryDeleteRequest,
  type PipelineHistoryEntry,
  type PipelineHistoryListResponse,
  type SavedPipeline,
  type SavedPipelineListResponse,
  type SavePipelineRequest,
} from '@burrowly/shared';
import { TextStore, type TextKind, type TextStoreOptions } from '../query/text-store';

const PIPELINES: TextKind<PipelineHistoryEntry, SavedPipeline> = {
  field: 'pipeline',
  historySchema: PipelineHistoryEntrySchema,
  savedSchema: SavedPipelineSchema,
  // As JSON, so a pipeline of the longest text the editor takes may fall just short.
  historyEntryMaxLength: QUERY_TEXT_MAX_LENGTH,
  logPrefix: 'pipelines',
  savedNoun: { one: 'saved pipeline', many: 'saved pipelines' },
};

/**
 * Pipeline history and saved pipelines of every connection, in
 * `pipelines.json`, apart from queries so neither crowds out the other and
 * an older Burrowly still reads `queries.json`. Pipelines are kept as raw
 * text, stages that are off commented out. See `TextStore`.
 */
export class PipelineStore {
  private readonly store: TextStore<string, PipelineHistoryEntry, SavedPipeline>;

  constructor(options: TextStoreOptions) {
    this.store = new TextStore(options, PIPELINES);
  }

  record(ref: CollectionRef, pipeline: string): Promise<void> {
    return this.store.record(ref, pipeline);
  }

  async listHistory(ref: CollectionRef): Promise<PipelineHistoryListResponse> {
    return { entries: await this.store.listHistory(ref) };
  }

  deleteHistory(request: HistoryDeleteRequest): Promise<{ deleted: number }> {
    return this.store.deleteHistory(request);
  }

  clearConnectionHistory(connectionId: string): Promise<void> {
    return this.store.clearConnectionHistory(connectionId);
  }

  async listSaved(ref: CollectionRef): Promise<SavedPipelineListResponse> {
    return { pipelines: await this.store.listSaved(ref) };
  }

  save({ pipeline, ...request }: SavePipelineRequest): Promise<SavedPipeline> {
    return this.store.save(request, pipeline);
  }

  deleteSaved(id: string): Promise<{ deleted: boolean }> {
    return this.store.deleteSaved(id);
  }

  deleteConnection(connectionId: string): Promise<void> {
    return this.store.deleteConnection(connectionId);
  }
}
