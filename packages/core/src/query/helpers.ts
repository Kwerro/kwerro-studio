// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonValue } from '../ejson/value';
import type { QueryErrorCode } from './errors';
import {
  dateFromMs,
  doubleText,
  hexToBase64,
  integerIn,
  isDecimalText,
  isObjectIdHex,
  numberOf,
  parseIsoDate,
  regexOptions,
  uuidValue,
} from './scalars';
import { binary, timestamp } from './wrappers';

/** One argument of a helper call: its value and its source text. */
export interface HelperArgument {
  value: BsonValue;
  source: string;
}

export interface HelperCall {
  name: string;
  /** Written with `new`, e.g. `new Date(…)`. */
  isNew: boolean;
  args: HelperArgument[];
  /** The current time, for `new Date()` and `ISODate()`. */
  now: () => number;
}

type Helper = (call: HelperCall) => BsonValue | QueryErrorCode;

const str = (arg: HelperArgument | undefined): string | undefined =>
  arg?.value.type === 'string' ? arg.value.value : undefined;

function int32(call: HelperCall): BsonValue | QueryErrorCode {
  const [arg, extra] = call.args;
  if (!arg || extra) return 'invalidArguments';
  const integer = integerIn(arg.value, 'int32');
  return integer === undefined ? 'invalidNumber' : { type: 'int32', value: String(integer) };
}

function int64(call: HelperCall): BsonValue | QueryErrorCode {
  const [arg, extra] = call.args;
  if (!arg || extra) return 'invalidArguments';
  const integer = integerIn(arg.value, 'int64');
  return integer === undefined ? 'invalidNumber' : { type: 'int64', value: String(integer) };
}

function double(call: HelperCall): BsonValue | QueryErrorCode {
  const [arg, extra] = call.args;
  if (!arg || extra) return 'invalidArguments';
  const number = numberOf(arg.value);
  return number === undefined ? 'invalidNumber' : { type: 'double', value: doubleText(number) };
}

function decimal(call: HelperCall): BsonValue | QueryErrorCode {
  const [arg, extra] = call.args;
  if (!arg || extra) return 'invalidArguments';
  const { value } = arg;
  let text: string | undefined;
  if (value.type === 'string') text = value.value.trim();
  else if (value.type === 'int32' || value.type === 'int64') text = value.value;
  // A number literal: its source text is exact, the double it reads as is not.
  else if (value.type === 'double') text = arg.source.replace(/^\+/, '');
  return text !== undefined && isDecimalText(text)
    ? { type: 'decimal128', value: text }
    : 'invalidDecimal';
}

/** `ISODate(…)` and `new Date(…)`: an ISO string, milliseconds, or nothing for now. */
function date(call: HelperCall): BsonValue | QueryErrorCode {
  if (call.name === 'Date' && !call.isNew) return 'dateNeedsNew';
  const [arg, extra] = call.args;
  if (extra) return 'invalidArguments';
  if (!arg) return dateFromMs(call.now()) ?? 'invalidDate';
  const text = str(arg);
  if (text !== undefined) {
    const ms = parseIsoDate(text, { localTime: call.name === 'Date' });
    return (ms === undefined ? undefined : dateFromMs(ms)) ?? 'invalidDate';
  }
  const ms = arg.value.type === 'string' ? undefined : numberOf(arg.value);
  return (ms === undefined ? undefined : dateFromMs(ms)) ?? 'invalidDate';
}

function objectId(call: HelperCall): BsonValue | QueryErrorCode {
  const [arg, extra] = call.args;
  const hex = str(arg);
  if (hex === undefined || extra) return 'invalidObjectId';
  return isObjectIdHex(hex) ? { type: 'objectId', hex: hex.toLowerCase() } : 'invalidObjectId';
}

function uuid(call: HelperCall): BsonValue | QueryErrorCode {
  const [arg, extra] = call.args;
  const text = str(arg);
  return (text === undefined || extra ? undefined : uuidValue(text)) ?? 'invalidUuid';
}

function binData(call: HelperCall): BsonValue | QueryErrorCode {
  const [subType, data, extra] = call.args;
  const sub = subType ? integerIn(subType.value, 'int32') : undefined;
  const base64 = str(data);
  if (sub === undefined || base64 === undefined || extra || subType?.value.type === 'string') {
    return 'invalidArguments';
  }
  if (sub < 0n || sub > 255n) return 'invalidBinary';
  return binary(base64, sub.toString(16));
}

function hexData(call: HelperCall): BsonValue | QueryErrorCode {
  const [subType, data, extra] = call.args;
  const sub = subType ? integerIn(subType.value, 'int32') : undefined;
  const hex = str(data);
  if (sub === undefined || hex === undefined || extra || subType?.value.type === 'string') {
    return 'invalidArguments';
  }
  const base64 = hexToBase64(hex);
  if (base64 === undefined || sub < 0n || sub > 255n) return 'invalidBinary';
  return binary(base64, sub.toString(16));
}

/** `Timestamp(t, i)` or `Timestamp({ t, i })`. */
function timestampHelper(call: HelperCall): BsonValue | QueryErrorCode {
  const [first, second, extra] = call.args;
  if (!first || extra) return 'invalidTimestamp';
  if (first.value.type === 'document' && !second) {
    const { fields } = first.value;
    if (fields.length !== 2) return 'invalidTimestamp';
    return timestamp(
      fields.find(([key]) => key === 't')?.[1],
      fields.find(([key]) => key === 'i')?.[1],
    );
  }
  return timestamp(first.value, second?.value);
}

function regExp(call: HelperCall): BsonValue | QueryErrorCode {
  const [pattern, flags, extra] = call.args;
  const source = str(pattern);
  const flagText = flags ? str(flags) : '';
  if (source === undefined || flagText === undefined || extra) return 'invalidArguments';
  const options = regexOptions(flagText);
  return options === undefined ? 'invalidRegexFlags' : { type: 'regex', pattern: source, options };
}

/** `Code("…")`: JavaScript as text, for `$function` and `$accumulator`. Never run here. */
function code(call: HelperCall): BsonValue | QueryErrorCode {
  const [source, extra] = call.args;
  const text = str(source);
  return text === undefined || extra ? 'invalidArguments' : { type: 'code', code: text };
}

function key(type: 'minKey' | 'maxKey'): Helper {
  return (call) => (call.args.length === 0 ? { type } : 'invalidArguments');
}

/** The shell helpers query text may use. Their arguments are always literals. */
const HELPERS: ReadonlyMap<string, Helper> = new Map([
  ['ObjectId', objectId],
  ['ISODate', date],
  ['Date', date],
  ['NumberInt', int32],
  ['Int32', int32],
  ['NumberLong', int64],
  ['Long', int64],
  ['Double', double],
  ['NumberDecimal', decimal],
  ['Decimal128', decimal],
  ['UUID', uuid],
  ['BinData', binData],
  ['HexData', hexData],
  ['Timestamp', timestampHelper],
  ['RegExp', regExp],
  ['MinKey', key('minKey')],
  ['MaxKey', key('maxKey')],
  ['Code', code],
]);

/** Names the editor offers for completion and highlights as helpers. */
export const queryHelperNames: readonly string[] = [...HELPERS.keys()];

export function isHelper(name: string): boolean {
  return HELPERS.has(name);
}

export function callHelper(call: HelperCall): BsonValue | QueryErrorCode {
  const helper = HELPERS.get(call.name);
  return helper ? helper(call) : 'unknownIdentifier';
}
