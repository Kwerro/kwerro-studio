// SPDX-License-Identifier: GPL-3.0-or-later

import type { Document, MongoClient } from 'mongodb';
import type { CollectionType, EditTargetRequest, EditTargetResponse } from '@burrowly/shared';
import { toBrowseError } from '../browse/browse-errors';
import type { OperationErrors, ReadOperations } from '../browse/read-operations';
import type { ConnectionStore } from '../connections/connection-store';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { toWriteError } from './write-errors';

const DEFAULT_MAX_TIME_MS = 30_000;

/** MongoDB 5.0, the first with `$getField`, which compare-and-set saves need. */
const DOCUMENT_EDITS_MIN_WIRE_VERSION = 13;

/** Time-series collections keep their documents (and their shard key) here. */
const BUCKETS_PREFIX = 'system.buckets.';

const WRITE_ERRORS: OperationErrors = { toError: toWriteError, logPrefix: 'edit' };

export interface WriteServiceOptions {
  /** The saved profile is read again before every write, so read-only applies at once. */
  profiles: Pick<ConnectionStore, 'profile'>;
  /** Shared with the readers: one registry of running operations, one cancel path. */
  operations: ReadOperations;
  logger: Logger;
  /** Server-side time limit for a single-document write. */
  maxTimeMs?: number;
}

function collectionType(type: unknown): CollectionType {
  return type === 'view' || type === 'timeseries' ? type : 'collection';
}

/**
 * The one way Burrowly changes data. Every write goes through `write`, which
 * refuses read-only connections before anything reaches the server. Code
 * elsewhere in main may not call the driver's write methods (an ESLint rule
 * enforces it), so this check cannot be skipped.
 */
export class WriteService {
  constructor(private readonly options: WriteServiceOptions) {}

  /** What the server allows on a collection, for turning off edit actions it would refuse. */
  targetInfo({
    connectionId,
    database,
    collection,
  }: EditTargetRequest): Promise<EditTargetResponse> {
    return this.options.operations.run('edit_target_info', connectionId, async (client) => {
      const hello = await client.db('admin').command({ hello: 1 }, { maxTimeMS: this.maxTimeMs });
      const entry = await this.collectionEntry(client, database, collection);
      const type = collectionType(entry['type']);
      const options = (entry['options'] ?? {}) as Document;
      const sharded = hello['msg'] === 'isdbgrid';
      const keyCollection = type === 'timeseries' ? `${BUCKETS_PREFIX}${collection}` : collection;
      return {
        type,
        capped: options['capped'] === true,
        shardKey: sharded ? await this.shardKey(client, `${database}.${keyCollection}`) : [],
        documentEdits:
          typeof hello['maxWireVersion'] === 'number' &&
          hello['maxWireVersion'] >= DOCUMENT_EDITS_MIN_WIRE_VERSION,
      };
    });
  }

  /**
   * Runs a write with the connection's live client, after checking that the
   * connection is not read-only. Server refusals map to WRITE_REFUSED.
   */
  protected async write<T>(
    operation: string,
    connectionId: string,
    work: (client: MongoClient, signal: AbortSignal) => Promise<T>,
    requestId?: string,
  ): Promise<T> {
    await this.assertWritable(connectionId);
    return this.options.operations.run(operation, connectionId, work, requestId, WRITE_ERRORS);
  }

  protected get maxTimeMs(): number {
    return this.options.maxTimeMs ?? DEFAULT_MAX_TIME_MS;
  }

  private async assertWritable(connectionId: string): Promise<void> {
    const profile = await this.options.profiles.profile(connectionId);
    if (!profile) {
      throw new UserFacingError('NOT_FOUND', 'This connection no longer exists.');
    }
    if (profile.readOnly) {
      this.options.logger.info('edit.refused_read_only');
      throw new UserFacingError(
        'READ_ONLY',
        'This connection is read-only. Turn off "Read-only" in its settings to change data.',
      );
    }
  }

  /**
   * The collection's listing with its options. Users who may only list the
   * collections they can read get the name and type alone, without options.
   */
  private async collectionEntry(
    client: MongoClient,
    database: string,
    collection: string,
  ): Promise<Document> {
    const db = client.db(database);
    let entries: Document[];
    try {
      entries = await db
        .listCollections({ name: collection }, { maxTimeMS: this.maxTimeMs })
        .toArray();
    } catch (error: unknown) {
      if (toBrowseError(error).code !== 'UNAUTHORIZED') throw error;
      entries = await db
        .listCollections(
          { name: collection },
          { nameOnly: true, authorizedCollections: true, maxTimeMS: this.maxTimeMs },
        )
        .toArray();
    }
    const [entry] = entries;
    if (!entry) throw new UserFacingError('NOT_FOUND', 'This collection no longer exists.');
    return entry;
  }

  /**
   * The shard key's fields from the cluster's metadata: empty when the
   * collection is not sharded, null when the user may not read it.
   */
  private async shardKey(client: MongoClient, namespace: string): Promise<string[] | null> {
    try {
      const entry = await client
        .db('config')
        .collection('collections')
        .findOne({ _id: namespace } as Document, {
          projection: { key: 1, unsplittable: 1, dropped: 1 },
          maxTimeMS: this.maxTimeMs,
        });
      // Since 8.0 the metadata also tracks unsharded collections, as unsplittable.
      if (!entry || entry['dropped'] === true || entry['unsplittable'] === true) return [];
      const key = entry['key'] as Document | undefined;
      return key ? Object.keys(key) : [];
    } catch (error: unknown) {
      if (toBrowseError(error).code === 'UNAUTHORIZED') return null;
      throw error;
    }
  }
}
