// SPDX-License-Identifier: GPL-3.0-or-later

import type { Db, Document, MongoClient } from 'mongodb';
import type { ScriptStatement } from '@burrowly/core';
import { UserFacingError } from '../ipc/user-facing-error';
import { maxTimeOf, optionsOf, parsedStatement, readPreferenceOf } from './script-values';

/*
 * A Script-mode `aggregate([…])` or `db.aggregate([…])`, as pipeline runs,
 * counts and pipelines that write take it. The pipeline itself is checked
 * by the callers (`readPipeline`, `writePipeline`); this reads where it
 * runs and its options.
 */

/** Options of a pipeline that reads, each read in its fixed way. */
const READ_OPTIONS = [
  'allowDiskUse',
  'collation',
  'comment',
  'hint',
  'let',
  'readConcern',
] as const;

/**
 * Options of a pipeline that writes. Not `comment`: the write path tags
 * each run with its own, which is how Stop finds it.
 */
const WRITE_OPTIONS = [
  'allowDiskUse',
  'collation',
  'hint',
  'let',
  'bypassDocumentValidation',
] as const;

/** Stages the server runs only on the admin database, whichever one the script is on. */
const ADMIN_STAGES = new Set(['$currentOp']);

/**
 * An aggregate statement's text, parsed here in main. Refused unless it
 * reads pages: an ending (`itcount()`) or `explain()` runs through
 * `script:run` instead.
 */
export function aggregateStatement(text: string): ScriptStatement {
  const statement = parsedStatement(text);
  const isAggregate = statement.operation === 'aggregate' || statement.operation === 'db.aggregate';
  if (!isAggregate || statement.ending || statement.explain) {
    throw new UserFacingError(
      'INVALID_QUERY',
      'This statement is not an aggregate that reads pages.',
    );
  }
  return statement;
}

/** The pipeline's text, `[ … ]`, as written in the statement. */
export function pipelineText(statement: ScriptStatement): string {
  return statement.args.pipeline?.text ?? '[]';
}

/** Driver options for a pipeline that reads, with the read preference. */
export function pipelineReadOptions(statement: ScriptStatement): Document {
  const readPreference = readPreferenceOf(statement);
  return { ...optionsOf(statement, READ_OPTIONS), ...(readPreference && { readPreference }) };
}

/** Driver options for a pipeline that writes. */
export function pipelineWriteOptions(statement: ScriptStatement): Document {
  return optionsOf(statement, WRITE_OPTIONS);
}

/** The server-side limit of a statement's pipeline: what it asks for, never more than `cap`. */
export function pipelineMaxTime(statement: ScriptStatement, cap: number): number {
  return maxTimeOf(statement, cap);
}

/**
 * Where `db.aggregate` runs: the script's database, or admin for stages
 * the server allows only there (`$currentOp`).
 */
export function databaseFor(client: MongoClient, database: string, firstOperator: string): Db {
  return client.db(databaseNameFor(database, firstOperator));
}

/** The name of the database `db.aggregate` runs on; see `databaseFor`. */
export function databaseNameFor(database: string, firstOperator: string): string {
  return ADMIN_STAGES.has(firstOperator) ? 'admin' : database;
}
