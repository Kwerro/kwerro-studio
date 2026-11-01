// SPDX-License-Identifier: GPL-3.0-or-later

import {
  HISTORY_ENTRY_MAX_LENGTH,
  HistoryEntrySchema,
  SavedQuerySchema,
  type CollectionRef,
  type HistoryDeleteRequest,
  type HistoryEntry,
  type HistoryListResponse,
  type QueryText,
  type SavedListResponse,
  type SavedQuery,
  type SaveQueryRequest,
} from '@burrowly/shared';
import { TextStore, type TextKind, type TextStoreOptions } from './text-store';

export type QueryStoreOptions = TextStoreOptions;

const QUERIES: TextKind<HistoryEntry, SavedQuery> = {
  field: 'query',
  historySchema: HistoryEntrySchema,
  savedSchema: SavedQuerySchema,
  historyEntryMaxLength: HISTORY_ENTRY_MAX_LENGTH,
  logPrefix: 'queries',
  savedNoun: { one: 'saved query', many: 'saved queries' },
};

/**
 * Query history and saved queries of every connection, in `queries.json`.
 * See `TextStore` for how they are kept.
 */
export class QueryStore {
  private readonly store: TextStore<QueryText, HistoryEntry, SavedQuery>;

  constructor(options: QueryStoreOptions) {
    this.store = new TextStore(options, QUERIES);
  }

  record(ref: CollectionRef, query: QueryText): Promise<void> {
    return this.store.record(ref, query);
  }

  async listHistory(ref: CollectionRef): Promise<HistoryListResponse> {
    return { entries: await this.store.listHistory(ref) };
  }

  deleteHistory(request: HistoryDeleteRequest): Promise<{ deleted: number }> {
    return this.store.deleteHistory(request);
  }

  clearConnectionHistory(connectionId: string): Promise<void> {
    return this.store.clearConnectionHistory(connectionId);
  }

  async listSaved(ref: CollectionRef): Promise<SavedListResponse> {
    return { queries: await this.store.listSaved(ref) };
  }

  save({ query, ...request }: SaveQueryRequest): Promise<SavedQuery> {
    return this.store.save(request, query);
  }

  deleteSaved(id: string): Promise<{ deleted: boolean }> {
    return this.store.deleteSaved(id);
  }

  deleteConnection(connectionId: string): Promise<void> {
    return this.store.deleteConnection(connectionId);
  }
}
