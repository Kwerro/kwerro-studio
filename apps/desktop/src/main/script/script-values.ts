// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, Int32, Long, ReadPreference, type Document } from 'mongodb';
import {
  countOption,
  parseScriptStatement,
  type ScriptStatement,
  type ScriptValue,
} from '@burrowly/core';
import type { ScriptNoticeCode } from '@burrowly/shared';
import { UserFacingError } from '../ipc/user-facing-error';
import { position } from '../query/query-documents';
import { QueryValueError, toDriverDocument, toDriverValue } from '../query/to-driver';

/*
 * From a parsed statement to what the driver takes. Messages name the
 * argument or option and give a position, never the text, which can hold
 * personal data.
 */

/** A statement's text, parsed here in main whatever the renderer checked. */
export function parsedStatement(text: string): ScriptStatement {
  const parsed = parseScriptStatement(text);
  if (!parsed.ok) {
    const { line, column } = position(text, parsed.error.offset);
    throw new UserFacingError(
      'INVALID_QUERY',
      `The statement is not valid (line ${line}, column ${column}).`,
    );
  }
  return parsed.value;
}

function sendable<T>(name: string, convert: () => T): T {
  try {
    return convert();
  } catch (error: unknown) {
    if (!(error instanceof QueryValueError)) throw error;
    throw new UserFacingError(
      'INVALID_QUERY',
      `The ${name} holds a value the server cannot be sent (${error.valueType}).`,
    );
  }
}

/** A statement's filter as the driver takes it; `{}` when it has none. */
export function filterOf(statement: ScriptStatement): Document {
  const filter = statement.args.filter;
  if (!filter || filter.value.type !== 'document') return {};
  const { value } = filter;
  return sendable('filter', () => toDriverDocument(value));
}

export function driverValue(name: string, value: ScriptValue): unknown {
  return sendable(name, () => toDriverValue(value.value));
}

/** The read concern written as a level or as `{ level }`, as the driver takes it. */
function readConcern(value: ScriptValue): { level: string } | undefined {
  const bson = value.value;
  if (bson.type === 'string') return { level: bson.value };
  if (bson.type === 'document') {
    const level = bson.fields.find(([key]) => key === 'level')?.[1];
    if (level?.type === 'string') return { level: level.value };
  }
  return undefined;
}

/** The read preference of `readPref(mode, tags)` or a `readPreference` option. */
export function readPreferenceOf(statement: ScriptStatement): ReadPreference | undefined {
  const mode = statement.options['readPreference']?.value;
  if (mode?.type !== 'string') return undefined;
  const tags = statement.options['readPreferenceTags'];
  const tagSets = tags ? (driverValue('readPref tag sets', tags) as Document[]) : undefined;
  return sendable('readPref', () => new ReadPreference(mode.value as never, tagSets));
}

/**
 * The time a statement may run on the server: what it asks for with
 * `maxTimeMS`, never more than `cap`.
 */
export function maxTimeOf(statement: ScriptStatement, cap: number): number {
  const asked = statement.options['maxTimeMS']?.value;
  const wanted = asked && 'value' in asked ? Number(asked.value) : cap;
  return wanted > 0 ? Math.min(wanted, cap) : cap;
}

/** Options the driver takes as plain numbers. */
const NUMBER_OPTIONS = new Set(['skip', 'limit', 'batchSize', 'scale']);

/**
 * Driver options for the named options a statement holds. Only names
 * listed by the caller are read, each in its fixed way; `maxTimeMS` and
 * `readPreference` are set by the caller.
 */
export function optionsOf(statement: ScriptStatement, names: readonly string[]): Document {
  const options: Document = {};
  for (const name of names) {
    const value = statement.options[name];
    if (!value) continue;
    if (name === 'readConcern') {
      const concern = readConcern(value);
      if (concern) options[name] = concern;
    } else if (NUMBER_OPTIONS.has(name)) {
      // The driver reads these as JavaScript numbers and ignores an Int32 or Long.
      options[name] = countOption(value);
    } else {
      options[name] = driverValue(name, value);
    }
  }
  return options;
}

const INT32_MAX = 2 ** 31 - 1;

/** A count as one canonical Extended JSON value: Int32 while it fits, else Int64. */
export function countValue(count: number): string {
  const value = count <= INT32_MAX ? new Int32(count) : Long.fromNumber(count);
  return BSON.EJSON.stringify(value, { relaxed: false });
}

/** The notices a statement's hints call for. */
export function noticesOf(statement: ScriptStatement): ScriptNoticeCode[] {
  return statement.hints.some((hint) => hint.code === 'countIsDeprecated')
    ? ['countIsDeprecated']
    : [];
}

/**
 * Canonical Extended JSON for each item of a list, until the list grows
 * past `budget` characters (after one item at least).
 */
export function boundedList(items: readonly unknown[], budget: number) {
  const texts: string[] = [];
  let length = 0;
  for (const item of items) {
    const text = BSON.EJSON.stringify(item, { relaxed: false });
    if (texts.length > 0 && length + text.length > budget) {
      return { texts, truncated: true };
    }
    texts.push(text);
    length += text.length;
  }
  return { texts, truncated: false };
}
