// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BinaryValue,
  BSONRegExpValue,
  BSONSymbolValue,
  CodeValue,
  DBPointerValue,
  DBRefValue,
  Decimal128Value,
  DoubleValue,
  Int32Value,
  LongDateValue,
  LongValue,
  MaxKeyValue,
  MinKeyValue,
  ObjectIdValue,
  TimestampValue,
  makeHexData,
  makeIsoDate,
  makeMd5,
  makeUuid,
  setRandomSource,
} from './bson';
import { displayOf, type Display } from './display';
import { CUT_SHORT, inspect } from './inspect';
import { PRINT_MAX_LENGTH, VALUE_MAX_LENGTH } from './limits';

/*
 * The shell prelude: Burrowly's own code that runs inside QuickJS once, before
 * any user input, and defines the shell's globals. It is bundled into one
 * script at build time.
 *
 * The engine installs a bridge object as `__burrowlyHost`. The prelude keeps
 * it in this closure and removes the global, so user code reaches the host
 * only through the functions defined here. The prelude adds `display` and
 * `text` to the bridge, which the engine calls to show each input's value.
 *
 * Always call host functions through the bridge (`host.print(…)`), never keep
 * a copy.
 */

interface HostBridge {
  /** Sends one printed line to the output. */
  print(text: string): void;
  /** `count` random bytes, as hex. */
  random(count: number): string;
  /** Set by the prelude: how an input's value is shown, or undefined for none. */
  display?: (value: unknown) => Display | undefined;
  /** Set by the prelude: a value as text (for thrown values that are not errors). */
  text?: (value: unknown) => string;
}

declare global {
  var __burrowlyHost: HostBridge | undefined;
}

function line(args: unknown[]): string {
  const limit = PRINT_MAX_LENGTH - CUT_SHORT.length;
  const text = args.map((arg) => inspect(arg, limit)).join(' ');
  return text.length > PRINT_MAX_LENGTH ? `${text.slice(0, limit)}${CUT_SHORT}` : text;
}

type Constructor = abstract new (...args: never[]) => unknown;

/** A class the shell can call with or without `new`, shown under its shell name. */
function callable<T extends Constructor>(name: string, type: T): T {
  Object.defineProperty(type, 'name', { value: name });
  return new Proxy(type, {
    apply: (target, _this, args: unknown[]) =>
      Reflect.construct(target as unknown as new (...rest: unknown[]) => unknown, args),
  });
}

function install(host: HostBridge): void {
  const define = (name: string, value: unknown): void => {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  };

  setRandomSource((count) => host.random(count));

  define('print', (...args: unknown[]): void => host.print(line(args)));
  define('printjson', (value: unknown): void => host.print(line([value])));

  const numberInt = callable('NumberInt', Int32Value);
  const numberLong = callable('NumberLong', LongValue);
  const numberDecimal = callable('NumberDecimal', Decimal128Value);
  const globals: Record<string, unknown> = {
    ObjectId: callable('ObjectId', ObjectIdValue),
    ISODate: makeIsoDate,
    NumberInt: numberInt,
    Int32: numberInt,
    NumberLong: numberLong,
    Long: numberLong,
    NumberDecimal: numberDecimal,
    Decimal128: numberDecimal,
    Double: callable('Double', DoubleValue),
    UUID: makeUuid,
    BinData: callable('BinData', BinaryValue),
    HexData: makeHexData,
    MD5: makeMd5,
    Timestamp: callable('Timestamp', TimestampValue),
    MinKey: callable('MinKey', MinKeyValue),
    MaxKey: callable('MaxKey', MaxKeyValue),
    Code: callable('Code', CodeValue),
    DBRef: callable('DBRef', DBRefValue),
    BSONRegExp: callable('BSONRegExp', BSONRegExpValue),
    BSONSymbol: callable('BSONSymbol', BSONSymbolValue),
    DBPointer: callable('DBPointer', DBPointerValue),
    LongDate: callable('LongDate', LongDateValue),
  };
  for (const [name, value] of Object.entries(globals)) define(name, value);

  host.display = (value: unknown): Display | undefined =>
    value === undefined ? undefined : displayOf(value, VALUE_MAX_LENGTH);
  host.text = (value: unknown): string => inspect(value, VALUE_MAX_LENGTH - CUT_SHORT.length);
}

const bridge = globalThis.__burrowlyHost;
delete globalThis.__burrowlyHost;
if (bridge) install(bridge);
