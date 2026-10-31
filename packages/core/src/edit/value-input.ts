// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonType, BsonValue } from '../ejson/value';
import { parseQueryDocument } from '../query/parse';
import {
  dateFromMs,
  doubleText,
  integerIn,
  isDecimalText,
  isObjectIdHex,
  numberOf,
  parseIsoDate,
} from '../query/scalars';
import { inlineLiteralText } from './literal-text';

/*
 * A value typed into one input box next to a type picker. Common types take
 * their plain text: a string without quotes, digits, an ISO date, the hex of
 * an ObjectId. The rest take the same shell syntax as the document editor,
 * e.g. `BinData(0, "…")` or `/^a/i`. Nothing is evaluated.
 */

/** The types offered when editing a value, in the order shown. */
export const editableTypes = [
  'string',
  'int32',
  'int64',
  'double',
  'decimal128',
  'boolean',
  'date',
  'objectId',
  'null',
  'document',
  'array',
  'binary',
  'regex',
  'timestamp',
  'minKey',
  'maxKey',
] as const satisfies readonly BsonType[];

/** Types whose value is fixed, so they need no text. */
export function takesNoText(type: BsonType): boolean {
  return type === 'null' || type === 'minKey' || type === 'maxKey' || type === 'undefined';
}

/** Why a typed value is not valid for the chosen type. */
export type ValueInputError =
  | 'notAnInteger'
  | 'outOfRange'
  | 'notANumber'
  | 'notADecimal'
  | 'notABoolean'
  | 'notADate'
  | 'notAnObjectId'
  | 'notThisType';

export type ValueInputResult =
  { ok: true; value: BsonValue } | { ok: false; error: ValueInputError };

const ok = (value: BsonValue): ValueInputResult => ({ ok: true, value });
const fail = (error: ValueInputError): ValueInputResult => ({ ok: false, error });

const MAX_DATE_MS = 8.64e15;

/** The text that stands for a value in its input box. */
export function inputText(value: BsonValue): string {
  switch (value.type) {
    case 'string':
      return value.value;
    case 'int32':
    case 'int64':
    case 'decimal128':
      return value.value;
    case 'double':
      return doubleText(Number(value.value));
    case 'boolean':
      return String(value.value);
    case 'date': {
      const ms = Number(value.ms);
      return Math.abs(ms) <= MAX_DATE_MS ? new Date(ms).toISOString() : value.ms;
    }
    case 'objectId':
      return value.hex;
    case 'null':
    case 'undefined':
    case 'minKey':
    case 'maxKey':
      return '';
    default:
      return inlineLiteralText(value);
  }
}

function integer(text: string, range: 'int32' | 'int64'): ValueInputResult {
  if (!/^[+-]?\d+$/.test(text)) return fail('notAnInteger');
  const value = integerIn({ type: 'string', value: text }, range);
  return value === undefined ? fail('outOfRange') : ok({ type: range, value: String(value) });
}

/** A value in shell syntax, which must turn out to be of this type. */
function literal(text: string, type: BsonType): ValueInputResult {
  // A wrapper field keeps the parser in charge of where the value ends.
  const parsed = parseQueryDocument(`{ v: ${text} }`, { allowUndefined: true });
  if (!parsed.ok || parsed.value.fields.length !== 1) return fail('notThisType');
  const value = parsed.value.fields[0]?.[1];
  return value?.type === type ? ok(value) : fail('notThisType');
}

/** Reads what was typed as a value of the chosen type. */
export function valueFromInput(input: string, type: BsonType): ValueInputResult {
  const text = input.trim();
  switch (type) {
    case 'string':
      // Strings keep their spaces.
      return ok({ type: 'string', value: input });
    case 'int32':
    case 'int64':
      return integer(text, type);
    case 'double': {
      const number = numberOf({ type: 'string', value: text });
      return number === undefined
        ? fail('notANumber')
        : ok({ type: 'double', value: doubleText(number) });
    }
    case 'decimal128':
      return isDecimalText(text) ? ok({ type: 'decimal128', value: text }) : fail('notADecimal');
    case 'boolean': {
      const lower = text.toLowerCase();
      if (lower !== 'true' && lower !== 'false') return fail('notABoolean');
      return ok({ type: 'boolean', value: lower === 'true' });
    }
    case 'date': {
      if (/^[+-]?\d+$/.test(text)) {
        const date = dateFromMs(Number(text));
        return date ? ok(date) : fail('notADate');
      }
      const ms = parseIsoDate(text);
      const date = ms === undefined ? undefined : dateFromMs(ms);
      return date ? ok(date) : fail('notADate');
    }
    case 'objectId':
      return isObjectIdHex(text)
        ? ok({ type: 'objectId', hex: text.toLowerCase() })
        : fail('notAnObjectId');
    case 'null':
    case 'minKey':
    case 'maxKey':
    case 'undefined':
      return ok({ type });
    case 'document':
      return literal(text === '' ? '{}' : text, 'document');
    case 'array':
      return literal(text === '' ? '[]' : text, 'array');
    default:
      return literal(text, type);
  }
}

/**
 * The text to start from when the user picks another type: the same text
 * when it still makes sense, otherwise the new type's empty value.
 */
export function inputForType(text: string, type: BsonType): string {
  if (takesNoText(type)) return '';
  if (valueFromInput(text, type).ok) return text;
  if (type === 'document') return '{}';
  if (type === 'array') return '[]';
  return type === 'string' ? text : '';
}
