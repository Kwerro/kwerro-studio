// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type MongoClient } from 'mongodb';
import type {
  CancelResponse,
  CollectionInfo,
  CollectionType,
  CountDocumentsRequest,
  CountDocumentsResponse,
  DatabaseInfo,
  FindDocumentsRequest,
  FindDocumentsResponse,
  ListCollectionsRequest,
  ListCollectionsResponse,
  ListDatabasesRequest,
  ListDatabasesResponse,
} from '@burrowly/shared';
import type { ConnectionService } from '../connections/connection-service';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { loggableErrorCode, toBrowseError } from './browse-errors';
import { pageSort } from './paging';

const DEFAULT_MAX_TIME_MS = 30_000;
/** Counting a view runs its pipeline; give up early and show the count as unknown. */
const COUNT_MAX_TIME_MS = 5_000;
/** Characters of Extended JSON after which a page stops early (at least one document is sent). */
const DEFAULT_PAGE_BUDGET = 16 * 1024 * 1024;

/**
 * Keeps every BSON type as its own class, so canonical Extended JSON tells
 * Int32, Int64 and Double apart and keeps regex flags JavaScript lacks.
 */
const PRESERVE_TYPES = {
  promoteValues: false,
  promoteLongs: false,
  promoteBuffers: false,
  bsonRegExp: true,
} as const;

/** Time-series collections store their data here; the user sees the time-series collection itself. */
const BUCKETS_PREFIX = 'system.buckets.';

export interface BrowseServiceOptions {
  sessions: Pick<ConnectionService, 'client'>;
  logger: Logger;
  /** Server-side time limit for each operation. */
  maxTimeMs?: number;
  /** Size limit of one page, in characters of Extended JSON. */
  pageBudget?: number;
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name);
}

function collectionType(type: unknown): CollectionType {
  return type === 'view' || type === 'timeseries' ? type : 'collection';
}

/**
 * Read-only access to databases, collections and documents of open
 * connections. Uses the live client owned by `ConnectionService`; it never
 * opens connections of its own.
 */
export class BrowseService {
  /** Operations that can be cancelled, by the renderer's request id. */
  private readonly running = new Map<string, AbortController>();

  constructor(private readonly options: BrowseServiceOptions) {}

  listDatabases({ connectionId }: ListDatabasesRequest): Promise<ListDatabasesResponse> {
    return this.run('list_databases', connectionId, async (client) => {
      // authorizedDatabases lets users without the listDatabases privilege see their own.
      const result = await client.db('admin').admin().listDatabases({
        authorizedDatabases: true,
        maxTimeMS: this.maxTimeMs,
      });
      const databases = result.databases.map(({ name, sizeOnDisk, empty }) => {
        const info: DatabaseInfo = { name };
        if (typeof sizeOnDisk === 'number') info.sizeOnDisk = sizeOnDisk;
        if (typeof empty === 'boolean') info.empty = empty;
        return info;
      });
      return { databases: databases.sort(byName) };
    });
  }

  listCollections({
    connectionId,
    database,
  }: ListCollectionsRequest): Promise<ListCollectionsResponse> {
    return this.run('list_collections', connectionId, async (client) => {
      // nameOnly is what makes authorizedCollections apply, and it avoids taking collection locks.
      const found = await client
        .db(database)
        .listCollections(
          {},
          { nameOnly: true, authorizedCollections: true, maxTimeMS: this.maxTimeMs },
        )
        .toArray();
      const collections: CollectionInfo[] = found
        .filter(({ name }) => !name.startsWith(BUCKETS_PREFIX))
        .map(({ name, type }) => ({ name, type: collectionType(type) }));
      return { collections: collections.sort(byName) };
    });
  }

  /**
   * One page of documents in canonical Extended JSON. Fetches one document
   * more than asked to learn whether another page follows, and stops early
   * once the page grows past the size budget.
   */
  find({
    requestId,
    connectionId,
    database,
    collection,
    sort,
    skip,
    limit,
  }: FindDocumentsRequest): Promise<FindDocumentsResponse> {
    return this.run(
      'find',
      connectionId,
      async (client, signal) => {
        const budget = this.options.pageBudget ?? DEFAULT_PAGE_BUDGET;
        const cursor = client
          .db(database)
          .collection(collection)
          .find(
            {},
            {
              ...PRESERVE_TYPES,
              sort: pageSort(sort),
              skip,
              limit: limit + 1,
              batchSize: limit + 1,
              maxTimeMS: this.maxTimeMs,
              allowDiskUse: true,
              signal,
            },
          );
        const documents: string[] = [];
        let size = 0;
        let hasMore = false;
        let truncatedBySize = false;
        try {
          for await (const document of cursor) {
            if (documents.length === limit) {
              hasMore = true;
              break;
            }
            const text = BSON.EJSON.stringify(document, { relaxed: false });
            if (documents.length > 0 && size + text.length > budget) {
              hasMore = true;
              truncatedBySize = true;
              break;
            }
            documents.push(text);
            size += text.length;
          }
        } finally {
          await cursor.close().catch(() => undefined);
        }
        return { documents, hasMore, truncatedBySize };
      },
      requestId,
    );
  }

  /**
   * The number of documents: from metadata for collections (instant, may be
   * slightly off), counted for views and time-series collections with a
   * short time limit, after which the count is unknown.
   */
  count({
    requestId,
    connectionId,
    database,
    collection,
    type,
  }: CountDocumentsRequest): Promise<CountDocumentsResponse> {
    return this.run(
      'count',
      connectionId,
      async (client, signal) => {
        const target = client.db(database).collection(collection);
        if (type === 'collection') {
          const count = await target.estimatedDocumentCount({ maxTimeMS: this.maxTimeMs });
          signal.throwIfAborted();
          return { count, estimated: true };
        }
        try {
          const count = await target.countDocuments({}, { maxTimeMS: COUNT_MAX_TIME_MS, signal });
          return { count, estimated: false };
        } catch (error: unknown) {
          if (toBrowseError(error).code !== 'TIMEOUT') throw error;
          return { count: null, estimated: false };
        }
      },
      requestId,
    );
  }

  /** Aborts a running find or count; false when it already finished. */
  cancel(requestId: string): CancelResponse {
    const controller = this.running.get(requestId);
    if (!controller) return { cancelled: false };
    controller.abort();
    return { cancelled: true };
  }

  private get maxTimeMs(): number {
    return this.options.maxTimeMs ?? DEFAULT_MAX_TIME_MS;
  }

  /**
   * Runs a read with the connection's live client. With a request id the
   * operation is registered (synchronously, so a cancel sent right after
   * the request finds it) and can be aborted through `cancel`.
   */
  private async run<T>(
    operation: string,
    connectionId: string,
    work: (client: MongoClient, signal: AbortSignal) => Promise<T>,
    requestId?: string,
  ): Promise<T> {
    const controller = new AbortController();
    if (requestId) {
      if (this.running.has(requestId)) {
        throw new UserFacingError('INVALID_REQUEST', 'This request is already running.');
      }
      this.running.set(requestId, controller);
    }
    try {
      const client = this.options.sessions.client(connectionId);
      if (!client) {
        throw new UserFacingError('NOT_CONNECTED', 'Connect to this connection first.');
      }
      controller.signal.throwIfAborted();
      return await work(client, controller.signal);
    } catch (error: unknown) {
      const userError = controller.signal.aborted
        ? new UserFacingError('CANCELLED', 'The operation was cancelled.')
        : toBrowseError(error);
      const fields = { operation, code: userError.code, cause: loggableErrorCode(error) };
      // Cancelling is routine (the user moved on); only real failures are warnings.
      if (userError.code === 'CANCELLED') this.options.logger.debug('browse.cancelled', fields);
      else this.options.logger.warn('browse.failed', fields);
      throw userError;
    } finally {
      if (requestId && this.running.get(requestId) === controller) this.running.delete(requestId);
    }
  }
}
