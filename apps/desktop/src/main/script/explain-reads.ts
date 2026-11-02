// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type Db, type Document, type MongoClient } from 'mongodb';
import { mentionsWriteStage, type ScriptStatement, type Verbosity } from '@burrowly/core';
import type { ScriptRunResponse } from '@burrowly/shared';
import { aggregateRead, readPipeline } from '../aggregate/read-pipeline';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { UserFacingError } from '../ipc/user-facing-error';
import { pipelineMaxTime, pipelineReadOptions, pipelineText } from './aggregate-statement';
import { findRead } from './find-statement';
import { driverValue, filterOf, noticesOf, optionsOf, readPreferenceOf } from './script-values';

/*
 * `.explain()` and `db.coll.explain(…)` on find, aggregate, count and
 * distinct: what the server would do, or with executionStats what it did.
 * An explain with execution statistics runs the read, so it has the same
 * server-side limit as the read. Pipelines are explained through
 * aggregateRead, and one that writes is refused: explaining it is not
 * offered from a script.
 */

export interface ExplainRun {
  statement: ScriptStatement;
  client: MongoClient;
  db: Db;
  collection: string;
  signal: AbortSignal;
  maxTimeMS: number;
}

function result(statement: ScriptStatement, plan: Document): ScriptRunResponse {
  const copy = { ...plan };
  delete copy['$clusterTime'];
  delete copy['operationTime'];
  return {
    kind: 'explain',
    plan: BSON.EJSON.stringify(copy, { relaxed: false }),
    verbosity: verbosityOf(statement),
    notices: noticesOf(statement),
  };
}

const verbosityOf = (statement: ScriptStatement): Verbosity => statement.explain ?? 'queryPlanner';

/** A find: its cursor's plan; with a count ending, the count's plan. */
export async function explainFind(run: ExplainRun): Promise<ScriptRunResponse> {
  const { statement } = run;
  if (statement.ending) return explainFindCount(run);
  const read = findRead(statement, run.maxTimeMS);
  const sort = statement.options['sort'];
  const cursor = run.db.collection(run.collection).find(read.filter, {
    ...PRESERVE_TYPES,
    ...read.options,
    ...(read.projection && { projection: read.projection }),
    ...(sort && { sort: driverValue('sort', sort) as Document }),
    ...(read.skip > 0 && { skip: read.skip }),
    ...(read.limit > 0 && { limit: read.limit }),
    signal: run.signal,
  });
  try {
    return result(
      statement,
      await cursor.explain({ verbosity: verbosityOf(statement), maxTimeMS: read.maxTimeMS }),
    );
  } finally {
    await cursor.close().catch(() => undefined);
  }
}

/** `explain().find(…).count()`: the plan of the count, with the chain's skip and limit for size(). */
async function explainFindCount(run: ExplainRun): Promise<ScriptRunResponse> {
  const { statement } = run;
  const read = findRead(statement, run.maxTimeMS);
  const applySkipLimit = statement.ending !== 'count';
  return explainCommand(run, {
    count: run.collection,
    query: read.filter,
    ...(applySkipLimit && read.skip > 0 && { skip: read.skip }),
    ...(applySkipLimit && read.limit > 0 && { limit: read.limit }),
    ...optionsOf(statement, ['hint', 'collation', 'comment']),
  });
}

/** `db.coll.explain().count(filter, options)`. */
export function explainCount(run: ExplainRun): Promise<ScriptRunResponse> {
  const { statement } = run;
  const options = optionsOf(statement, ['skip', 'limit', 'hint', 'collation', 'comment']);
  return explainCommand(run, { count: run.collection, query: filterOf(statement), ...options });
}

/** `db.coll.explain().distinct(field, filter, options)`. */
export function explainDistinct(run: ExplainRun): Promise<ScriptRunResponse> {
  const { statement } = run;
  const field = statement.args.field;
  if (field?.value.type !== 'string') {
    throw new UserFacingError('INVALID_QUERY', 'distinct needs the name of a field.');
  }
  return explainCommand(run, {
    distinct: run.collection,
    key: driverValue('field', field),
    query: filterOf(statement),
    ...optionsOf(statement, ['hint', 'collation', 'comment']),
  });
}

/** An explain of a count or distinct, written out here: these only read. */
async function explainCommand(run: ExplainRun, explained: Document): Promise<ScriptRunResponse> {
  const readPreference = readPreferenceOf(run.statement);
  const plan = await run.db.command(
    { explain: explained, verbosity: verbosityOf(run.statement), maxTimeMS: run.maxTimeMS },
    { ...PRESERVE_TYPES, ...(readPreference && { readPreference }), signal: run.signal },
  );
  return result(run.statement, plan);
}

/** An aggregate's plan, through the guarded read path. */
export async function explainAggregate(run: ExplainRun): Promise<ScriptRunResponse> {
  const { statement } = run;
  const pipelineValue = statement.args.pipeline?.value;
  if (pipelineValue && mentionsWriteStage(pipelineValue)) {
    throw new UserFacingError(
      'INVALID_QUERY',
      'A pipeline that writes ($out or $merge) cannot be explained from a script.',
    );
  }
  const pipeline = readPipeline(pipelineText(statement));
  const cursor = aggregateRead(run.db.collection(run.collection), pipeline.stages, {
    ...PRESERVE_TYPES,
    allowDiskUse: true,
    ...pipelineReadOptions(statement),
    signal: run.signal,
  });
  try {
    return result(
      statement,
      await cursor.explain({
        verbosity: verbosityOf(statement),
        maxTimeMS: pipelineMaxTime(statement, run.maxTimeMS),
      }),
    );
  } finally {
    await cursor.close().catch(() => undefined);
  }
}
