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
import { andThen, drive, requestFlow, setCallHost, type CallHost } from './call';
import { Bulk, BulkFind } from './bulk';
import { attachHelp, topicHelp } from './help';
import { ReplicaSet, Sharding } from './replica';
import { Mongo, Session } from './session';
import { show } from './show';
import { ChangeStream } from './watch';
import { Cursor, SHOWN_BATCH, TAKE, type ShownBatch } from './cursor';
import { Collection, checkDatabaseName, databaseNamed, Database, setMongo } from './database';
import { displayOf, type Display } from './display';
import { EXPLAINS, Explainable } from './explain';
import { CUT_SHORT, inspect } from './inspect';
import { PRINT_MAX_LENGTH, VALUE_MAX_LENGTH } from './limits';
import { passwordHandle } from './password';
import { SHELL_TEXT } from './shell-text';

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

interface HostBridge extends CallHost {
  /** Sends one printed line to the output. */
  print(text: string): void;
  /** `count` random bytes, as hex. */
  random(count: number): string;
  /** Set by the engine before each input: the shell's database, which `db` starts at. */
  database?: string;
  /** Set by the engine while it shows an input's value. */
  value?: unknown;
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

/** Documents shown at once for a cursor, by `it`: data in the document views, with `more`. */
class CursorBatch implements ShownBatch {
  constructor(
    readonly documents: unknown[],
    readonly more: boolean,
  ) {}

  [SHELL_TEXT](): string {
    return inspect(this.documents, VALUE_MAX_LENGTH - CUT_SHORT.length);
  }
}

function shownBatch(batch: ShownBatch): Display {
  const display = displayOf(batch.documents, VALUE_MAX_LENGTH);
  return display.type === 'data' && batch.more ? { ...display, more: true } : display;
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

  setCallHost(host);

  // The shell's database: set by `use` or by assigning `db`, else main's for the shell.
  let current: string | undefined;
  const database = (): Database => {
    current ??= checkDatabaseName(host.database ?? 'test');
    return databaseNamed(current);
  };
  Object.defineProperty(globalThis, 'db', {
    get: database,
    set: (value: unknown) => {
      if (!(value instanceof Database)) throw new TypeError('db can only be set to a database.');
      current = value.getName();
    },
    configurable: true,
  });

  define('use', (name: unknown): unknown => {
    const checked = checkDatabaseName(name);
    const switched = (): string => {
      current = checked;
      return `switched to db ${checked}`;
    };
    const reply = drive(requestFlow({ op: 'use', database: checked }));
    return reply instanceof Promise ? reply.then(switched) : switched();
  });

  /** The cursor `it` goes on with: the last one shown. */
  let shown: Cursor | undefined;
  Object.defineProperty(globalThis, 'it', {
    get: (): unknown => {
      if (!shown)
        throw new Error('There is no cursor to go on with: run a find or an aggregate first.');
      const batch = drive(shown[TAKE](SHOWN_BATCH));
      const wrap = ({ documents, more }: ShownBatch) => new CursorBatch(documents, more);
      return batch instanceof Promise ? batch.then(wrap) : wrap(batch);
    },
    configurable: true,
  });

  define('show', (what: unknown): unknown =>
    show(String(what), database(), (text) => host.print(text)),
  );

  define('passwordPrompt', (): unknown =>
    andThen(drive(requestFlow({ op: 'passwordPrompt' })), (id) => passwordHandle(String(id))),
  );

  attachHelp(Database, 'database');
  attachHelp(Collection, 'collection');
  attachHelp(Cursor, 'cursor');
  attachHelp(Bulk, 'bulk');
  attachHelp(BulkFind, 'bulkFind');
  attachHelp(Explainable, 'explainable');
  attachHelp(ChangeStream, 'changeStream');
  attachHelp(Mongo, 'mongo');
  attachHelp(Session, 'session');
  const connection = new Mongo();
  setMongo(() => connection);
  attachHelp(ReplicaSet, 'rs');
  attachHelp(Sharding, 'sh');
  // `help` alone is turned into `help()` by the engine.
  define('help', () => topicHelp('shell'));
  define('rs', new ReplicaSet((text) => host.print(text)));
  define('sh', new Sharding());

  host.display = (value: unknown): Display | undefined => {
    if (value === undefined) return undefined;
    if (value instanceof CursorBatch) return shownBatch(value);
    if (value instanceof Cursor && value[EXPLAINS]) {
      const plan = value.explain(value[EXPLAINS]);
      return displayOf(plan instanceof Promise ? value : plan, VALUE_MAX_LENGTH);
    }
    if (value instanceof Cursor) {
      const batch = drive(value[TAKE](SHOWN_BATCH));
      // Shown while the engine can wait for main, so the batch is here.
      if (batch instanceof Promise) return displayOf(value, VALUE_MAX_LENGTH);
      shown = value;
      return shownBatch(batch);
    }
    return displayOf(value, VALUE_MAX_LENGTH);
  };
  // The engine shows an input's value by running this, so that showing may read from main.
  Object.defineProperty(globalThis, '__burrowlyShow', {
    value: (): Display | undefined => host.display?.(host.value),
    writable: false,
    configurable: false,
    enumerable: false,
  });
  host.text = (value: unknown): string => inspect(value, VALUE_MAX_LENGTH - CUT_SHORT.length);
}

const bridge = globalThis.__burrowlyHost;
delete globalThis.__burrowlyHost;
if (bridge) install(bridge);
