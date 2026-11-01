// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type Db, type MongoClient } from 'mongodb';
import type { ScriptOperation, ScriptStatement } from '@burrowly/core';
import type { CollectionRef, IpcParsedRequest, ScriptRunResponse } from '@burrowly/shared';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { queryRejection, toBrowseError } from '../browse/browse-errors';
import type { OperationErrors, ReadOperations } from '../browse/read-operations';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { aggregateRead, readPipeline } from '../aggregate/read-pipeline';
import {
  databaseFor,
  pipelineMaxTime,
  pipelineReadOptions,
  pipelineText,
} from './aggregate-statement';
import { countOptions, findRead } from './find-statement';
import {
  boundedList,
  countValue,
  driverValue,
  filterOf,
  maxTimeOf,
  noticesOf,
  optionsOf,
  parsedStatement,
  readPreferenceOf,
} from './script-values';

/*
 * Runs Script-mode statements other than a plain find. Main parses each
 * statement's text again and maps its operation to one fixed function
 * below; nothing is looked up by name from the text. Everything here only
 * reads.
 */

/** Server-side limit of a statement, unless it asks for less with `maxTimeMS`. */
const MAX_TIME_MS = 30_000;
/** Characters of Extended JSON after which a list result stops. */
const LIST_BUDGET = 16 * 1024 * 1024;

const SCRIPT_ERRORS: OperationErrors = {
  toError: (error) => queryRejection(error) ?? toBrowseError(error),
  logPrefix: 'script',
};

export interface ScriptRunnerOptions {
  operations: ReadOperations;
  logger: Logger;
  /** Server-side limit of a statement. */
  maxTimeMs?: number;
  /** Size limit of a list result, in characters of Extended JSON. */
  listBudget?: number;
}

/** Where one statement runs, as main resolved it. */
interface Run {
  statement: ScriptStatement;
  client: MongoClient;
  db: Db;
  collection: string;
  signal: AbortSignal;
}

/** The collection a statement reads: the one it names, else the tab's. */
function collectionOf(statement: ScriptStatement, tabCollection: string): string {
  return statement.collection?.name ?? tabCollection;
}

export class ScriptRunner {
  constructor(private readonly options: ScriptRunnerOptions) {}

  private get maxTimeMs(): number {
    return this.options.maxTimeMs ?? MAX_TIME_MS;
  }

  async run(request: IpcParsedRequest<'script:run'>): Promise<ScriptRunResponse> {
    const { requestId, connectionId, database } = request;
    const statement = parsedStatement(request.statement);
    return await this.options.operations.run(
      `script.${statement.operation}`,
      connectionId,
      async (client, signal) => {
        const run: Run = {
          statement,
          client,
          db: client.db(database),
          collection: collectionOf(statement, request.collection),
          signal,
        };
        const result = await this.dispatch(statement.operation, run);
        this.options.logger.debug('script.ran', {
          operation: statement.operation,
          kind: result.kind,
        });
        return result;
      },
      requestId,
      SCRIPT_ERRORS,
    );
  }

  /**
   * Where a statement is kept in history: under the collection it reads,
   * or for a statement on the database, under the tab's collection.
   */
  historyRef(request: IpcParsedRequest<'script:run'>): CollectionRef {
    const statement = parsedStatement(request.statement);
    return {
      connectionId: request.connectionId,
      database: request.database,
      collection: collectionOf(statement, request.collection),
    };
  }

  /** The one function for each operation. */
  private dispatch(operation: ScriptOperation, run: Run): Promise<ScriptRunResponse> {
    switch (operation) {
      case 'findOne':
        return this.findOne(run);
      case 'countDocuments':
      case 'count':
        return this.countDocuments(run);
      case 'estimatedDocumentCount':
        return this.estimatedDocumentCount(run);
      case 'distinct':
        return this.distinct(run);
      case 'find':
        return this.find(run);
      case 'aggregate':
      case 'db.aggregate':
        return this.pipelineCount(run);
      case 'watch':
      case 'getIndexes':
      case 'getIndexKeys':
      case 'stats':
      case 'dataSize':
      case 'storageSize':
      case 'totalIndexSize':
      case 'totalSize':
      case 'isCapped':
      case 'latencyStats':
      case 'getShardDistribution':
      case 'getSearchIndexes':
      case 'db.getCollectionNames':
      case 'db.getCollectionInfos':
      case 'db.stats':
      case 'db.version':
      case 'db.serverStatus':
      case 'db.hostInfo':
      case 'db.getProfilingStatus':
      case 'db.currentOp':
      case 'db.watch':
      case 'db.getUsers':
      case 'db.getUser':
      case 'db.getRoles':
      case 'db.getRole':
      case 'db.runCommand':
      case 'db.adminCommand':
        return Promise.reject(
          new UserFacingError('INVALID_QUERY', 'This method cannot be run from a script yet.'),
        );
    }
  }

  /**
   * A find ending in `count()`, `size()` or `itcount()`: a number. `count()`
   * ignores the chain's skip and limit, as in the shell; `size()` applies
   * them, and so does `itcount()`, counted on the server rather than by
   * reading every document. A find without an ending reads pages through
   * `browse:find` instead.
   */
  private async find({ statement, db, collection, signal }: Run): Promise<ScriptRunResponse> {
    if (!statement.ending) {
      throw new UserFacingError('INVALID_QUERY', 'This method cannot be run from a script yet.');
    }
    const read = findRead(statement, this.maxTimeMs);
    const applySkipLimit = statement.ending !== 'count';
    const count = await db.collection(collection).countDocuments(read.filter, {
      ...countOptions(statement),
      ...(applySkipLimit && read.skip > 0 && { skip: read.skip }),
      ...(applySkipLimit && read.limit > 0 && { limit: read.limit }),
      maxTimeMS: read.maxTimeMS,
      signal,
    });
    return { kind: 'value', value: countValue(count), notices: noticesOf(statement) };
  }

  /**
   * An aggregate ending in `itcount()`: how many documents the pipeline
   * outputs, counted on the server. Without an ending, a pipeline pages
   * through `aggregate:run` instead.
   */
  private async pipelineCount({
    statement,
    client,
    db,
    collection,
    signal,
  }: Run): Promise<ScriptRunResponse> {
    if (statement.ending !== 'itcount') {
      throw new UserFacingError('INVALID_QUERY', 'This method cannot be run from a script yet.');
    }
    const pipeline = readPipeline(pipelineText(statement));
    const target =
      statement.operation === 'db.aggregate'
        ? databaseFor(client, db.databaseName, pipeline.operators[0] ?? '')
        : db.collection(collection);
    const cursor = aggregateRead(target, [...pipeline.stages, { $count: 'count' }], {
      allowDiskUse: true,
      ...pipelineReadOptions(statement),
      maxTimeMS: pipelineMaxTime(statement, this.maxTimeMs),
      signal,
    });
    try {
      const [result] = (await cursor.toArray()) as { count?: unknown }[];
      return { kind: 'value', value: countValue(Number(result?.count ?? 0)), notices: [] };
    } finally {
      await cursor.close().catch(() => undefined);
    }
  }

  private async findOne({ statement, db, collection, signal }: Run): Promise<ScriptRunResponse> {
    const readPreference = readPreferenceOf(statement);
    const document = await db.collection(collection).findOne(filterOf(statement), {
      ...PRESERVE_TYPES,
      ...optionsOf(statement, [
        'projection',
        'sort',
        'skip',
        'hint',
        'collation',
        'comment',
        'min',
        'max',
        'returnKey',
        'showRecordId',
        'let',
        'readConcern',
      ]),
      ...(readPreference && { readPreference }),
      maxTimeMS: maxTimeOf(statement, this.maxTimeMs),
      signal,
    });
    return {
      kind: 'document',
      document: document ? BSON.EJSON.stringify(document, { relaxed: false }) : null,
      notices: [],
    };
  }

  /** `countDocuments`, and the deprecated `count`, which runs as it. */
  private async countDocuments({
    statement,
    db,
    collection,
    signal,
  }: Run): Promise<ScriptRunResponse> {
    const readPreference = readPreferenceOf(statement);
    const count = await db.collection(collection).countDocuments(filterOf(statement), {
      ...optionsOf(statement, ['skip', 'limit', 'hint', 'collation', 'comment', 'readConcern']),
      ...(readPreference && { readPreference }),
      maxTimeMS: maxTimeOf(statement, this.maxTimeMs),
      signal,
    });
    return { kind: 'value', value: countValue(count), notices: noticesOf(statement) };
  }

  /** The collection's count from its metadata, as the `count` command gives it. */
  private async estimatedDocumentCount({
    statement,
    db,
    collection,
    signal,
  }: Run): Promise<ScriptRunResponse> {
    const readPreference = readPreferenceOf(statement);
    const reply = await db.command(
      {
        count: collection,
        ...optionsOf(statement, ['comment', 'readConcern']),
        maxTimeMS: maxTimeOf(statement, this.maxTimeMs),
      },
      { ...(readPreference && { readPreference }), signal },
    );
    return { kind: 'value', value: countValue(Number(reply['n'] ?? 0)), notices: [] };
  }

  /** The distinct values of a field, as the `distinct` command gives them. */
  private async distinct({ statement, db, collection, signal }: Run): Promise<ScriptRunResponse> {
    const field = statement.args.field;
    if (field?.value.type !== 'string') {
      throw new UserFacingError('INVALID_QUERY', 'distinct needs the name of a field.');
    }
    const readPreference = readPreferenceOf(statement);
    const reply = await db.command(
      {
        distinct: collection,
        key: driverValue('field', field),
        query: filterOf(statement),
        ...optionsOf(statement, ['collation', 'hint', 'comment', 'readConcern']),
        maxTimeMS: maxTimeOf(statement, this.maxTimeMs),
      },
      { ...PRESERVE_TYPES, ...(readPreference && { readPreference }), signal },
    );
    const values: unknown = reply['values'];
    const { texts, truncated } = boundedList(
      Array.isArray(values) ? values : [],
      this.options.listBudget ?? LIST_BUDGET,
    );
    return { kind: 'values', values: texts, truncated, notices: [] };
  }
}
