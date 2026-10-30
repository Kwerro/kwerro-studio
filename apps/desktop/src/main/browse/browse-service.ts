// SPDX-License-Identifier: GPL-3.0-or-later

import type { MongoClient } from 'mongodb';
import type {
  CollectionInfo,
  CollectionType,
  DatabaseInfo,
  ListCollectionsRequest,
  ListCollectionsResponse,
  ListDatabasesRequest,
  ListDatabasesResponse,
} from '@burrowly/shared';
import type { ConnectionService } from '../connections/connection-service';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { loggableErrorCode, toBrowseError } from './browse-errors';

const DEFAULT_MAX_TIME_MS = 30_000;

/** Time-series collections store their data here; the user sees the time-series collection itself. */
const BUCKETS_PREFIX = 'system.buckets.';

export interface BrowseServiceOptions {
  sessions: Pick<ConnectionService, 'client'>;
  logger: Logger;
  /** Server-side time limit for each operation. */
  maxTimeMs?: number;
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

  private get maxTimeMs(): number {
    return this.options.maxTimeMs ?? DEFAULT_MAX_TIME_MS;
  }

  private async run<T>(
    operation: string,
    connectionId: string,
    work: (client: MongoClient) => Promise<T>,
  ): Promise<T> {
    const client = this.options.sessions.client(connectionId);
    if (!client) {
      throw new UserFacingError('NOT_CONNECTED', 'Connect to this connection first.');
    }
    try {
      return await work(client);
    } catch (error: unknown) {
      const userError = toBrowseError(error);
      this.options.logger.warn('browse.failed', {
        operation,
        code: userError.code,
        cause: loggableErrorCode(error),
      });
      throw userError;
    }
  }
}
