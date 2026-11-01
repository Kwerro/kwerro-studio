// SPDX-License-Identifier: GPL-3.0-or-later

import type { Document } from 'mongodb';
import { countOption, type ScriptStatement } from '@burrowly/core';
import { UserFacingError } from '../ipc/user-facing-error';
import { QueryValueError, toDriverDocument } from '../query/to-driver';
import { filterOf, maxTimeOf, optionsOf, parsedStatement, readPreferenceOf } from './script-values';

/*
 * A Script-mode find with cursor options, as page reads, counts and
 * exports take it. Options that only make sense for a cursor kept open
 * (`batchSize`, `noCursorTimeout`, `tailable`) are accepted by the parser
 * and left out here: every page is its own short read.
 */

/** Cursor options a page read passes to the server, each read in its fixed way. */
const FIND_OPTIONS = [
  'hint',
  'collation',
  'comment',
  'min',
  'max',
  'returnKey',
  'showRecordId',
  'allowDiskUse',
  'readConcern',
  'let',
] as const;

/** Options a count of the same find passes to the server. */
const COUNT_OPTIONS = ['hint', 'collation', 'comment', 'readConcern'] as const;

/**
 * A find statement's text, parsed here in main. Refused unless it is a
 * find that reads pages: a chain ending (`count()`) or `explain()` runs
 * through `script:run` instead.
 */
export function findStatement(text: string): ScriptStatement {
  const statement = parsedStatement(text);
  if (statement.operation !== 'find' || statement.ending || statement.explain) {
    throw new UserFacingError('INVALID_QUERY', 'This statement is not a find that reads pages.');
  }
  return statement;
}

/** The parts of a find statement a read needs. */
export interface FindRead {
  filter: Document;
  projection?: Document;
  skip: number;
  limit: number;
  /** Cursor options for the driver, including the read preference. */
  options: Document;
  /** The server-side limit: the statement's `maxTimeMS`, never more than `cap`. */
  maxTimeMS: number;
}

export function findRead(statement: ScriptStatement, cap: number): FindRead {
  const projection = statement.options['projection']?.value;
  const readPreference = readPreferenceOf(statement);
  return {
    filter: filterOf(statement),
    ...(projection?.type === 'document' &&
      projection.fields.length > 0 && {
        projection: sendable(() => toDriverDocument(projection)),
      }),
    skip: countOption(statement.options['skip']),
    limit: countOption(statement.options['limit']),
    options: {
      ...optionsOf(statement, FIND_OPTIONS),
      ...(readPreference && { readPreference }),
    },
    maxTimeMS: maxTimeOf(statement, cap),
  };
}

/** Count options for the same find (its filter comes from `findRead`). */
export function countOptions(statement: ScriptStatement): Document {
  const readPreference = readPreferenceOf(statement);
  return {
    ...optionsOf(statement, COUNT_OPTIONS),
    ...(readPreference && { readPreference }),
  };
}

function sendable<T>(convert: () => T): T {
  try {
    return convert();
  } catch (error: unknown) {
    if (!(error instanceof QueryValueError)) throw error;
    throw new UserFacingError(
      'INVALID_QUERY',
      `The projection holds a value the server cannot be sent (${error.valueType}).`,
    );
  }
}
