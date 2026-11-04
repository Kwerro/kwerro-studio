// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type Db, type MongoClient } from 'mongodb';
import { isWriteOperation, type ReadOperation, type ScriptStatement } from '@burrowly/core';
import type { CollectionRef, IpcParsedRequest, ScriptRunResponse } from '@burrowly/shared';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { queryRejection, toBrowseError } from '../browse/browse-errors';
import type { OperationErrors, ReadOperations } from '../browse/read-operations';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { aggregateRead, readPipeline } from '../aggregate/read-pipeline';
import { namesCurrentOps, type PasswordGate } from '../shell/password-gate';
import {
  databaseFor,
  pipelineMaxTime,
  pipelineReadOptions,
  pipelineText,
} from './aggregate-statement';
import { countOptions, findRead } from './find-statement';
import * as explain from './explain-reads';
import * as info from './info-reads';
import { checkedCommand, profilingStatus, runReadCommand } from './run-command';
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

  private get passwordGate(): PasswordGate {
    return this.options.operations.passwordGate;
  }

  async run(request: IpcParsedRequest<'script:run'>): Promise<ScriptRunResponse> {
    const { requestId, connectionId, database } = request;
    const statement = parsedStatement(request.statement);
    const { operation } = statement;
    // Writes never run here: they go through WriteService, after a preview and confirmation.
    if (isWriteOperation(operation)) {
      throw new UserFacingError(
        'INVALID_QUERY',
        'This method changes data: it runs only after a preview and confirmation.',
      );
    }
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
        const result = await this.dispatch(operation, run);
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
  private dispatch(operation: ReadOperation, run: Run): Promise<ScriptRunResponse> {
    switch (operation) {
      case 'findOne':
        return this.findOne(run);
      case 'countDocuments':
        return this.countDocuments(run);
      case 'count':
        return run.statement.explain
          ? explain.explainCount(this.explainRun(run))
          : this.countDocuments(run);
      case 'estimatedDocumentCount':
        return this.estimatedDocumentCount(run);
      case 'distinct':
        return run.statement.explain
          ? explain.explainDistinct(this.explainRun(run))
          : this.distinct(run);
      case 'find':
        return run.statement.explain ? explain.explainFind(this.explainRun(run)) : this.find(run);
      case 'aggregate':
        return run.statement.explain
          ? explain.explainAggregate(this.explainRun(run))
          : this.pipelineCount(run);
      case 'db.aggregate':
        return this.pipelineCount(run);
      case 'getIndexes':
        return info.getIndexes(this.infoRun(run));
      case 'getIndexKeys':
        return info.getIndexKeys(this.infoRun(run));
      case 'stats':
        return info.stats(this.infoRun(run));
      case 'dataSize':
      case 'storageSize':
      case 'totalIndexSize':
      case 'totalSize':
        return info.size(this.infoRun(run), operation);
      case 'isCapped':
        return info.isCapped(this.infoRun(run));
      case 'latencyStats':
        return info.latencyStats(this.infoRun(run));
      case 'getShardDistribution':
        return info.getShardDistribution(this.infoRun(run));
      case 'getSearchIndexes':
        return info.getSearchIndexes(this.infoRun(run));
      case 'db.getCollectionNames':
        return info.getCollectionNames(this.infoRun(run));
      case 'db.getCollectionInfos':
        return info.getCollectionInfos(this.infoRun(run));
      case 'db.stats':
        return info.databaseStats(this.infoRun(run));
      case 'db.version':
        return info.version(this.infoRun(run));
      case 'db.serverStatus':
        return info.serverStatus(this.infoRun(run));
      case 'db.hostInfo':
        return info.hostInfo(this.infoRun(run));
      case 'db.getProfilingStatus':
        return this.profilingStatus(run);
      case 'db.currentOp':
        return this.passwordGate.readingOperations(() => info.currentOp(this.infoRun(run)));
      case 'db.getUsers':
        return info.getUsers(this.infoRun(run));
      case 'db.getUser':
        return info.getUser(this.infoRun(run));
      case 'db.getRoles':
        return info.getRoles(this.infoRun(run));
      case 'db.getRole':
        return info.getRole(this.infoRun(run));
      case 'db.runCommand':
      case 'db.adminCommand':
        return this.runCommand(run, operation === 'db.adminCommand');
      case 'watch':
      case 'db.watch':
        return Promise.reject(
          new UserFacingError('INVALID_QUERY', 'This method cannot be run from a script yet.'),
        );
    }
  }

  private explainRun(run: Run): explain.ExplainRun {
    return { ...run, maxTimeMS: maxTimeOf(run.statement, this.maxTimeMs) };
  }

  private infoRun(run: Run): info.InfoRun {
    return {
      ...run,
      maxTimeMS: maxTimeOf(run.statement, this.maxTimeMs),
      listBudget: this.options.listBudget ?? LIST_BUDGET,
    };
  }

  /**
   * `db.runCommand` and `db.adminCommand`: only commands on the read-only
   * allowlist, checked by name and every field before anything is sent.
   */
  private async runCommand(
    { statement, client, db, signal }: Run,
    admin: boolean,
  ): Promise<ScriptRunResponse> {
    const argument = statement.args.command?.value;
    if (!argument) throw new UserFacingError('INVALID_QUERY', 'Name the command to run.');
    const { command } = checkedCommand(argument, this.maxTimeMs);
    const reply = await this.passwordGate.readingWhen(namesCurrentOps(command), () =>
      runReadCommand(admin ? client.db('admin') : db, command, signal),
    );
    return { kind: 'document', document: reply, notices: [] };
  }

  private async profilingStatus({ db, signal }: Run): Promise<ScriptRunResponse> {
    return { kind: 'document', document: await profilingStatus(db, signal), notices: [] };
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
    return this.passwordGate.readingWhen(namesCurrentOps(pipeline.stages), async () => {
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
    });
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
