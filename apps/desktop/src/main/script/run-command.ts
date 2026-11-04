// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type ClientSession, type Db, type Document } from 'mongodb';
import {
  VERBOSITIES,
  fitsKind,
  mentionsWriteStage,
  type BsonDocument,
  type BsonValue,
} from '@burrowly/core';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { UserFacingError } from '../ipc/user-facing-error';
import { QueryValueError, toDriverDocument } from '../query/to-driver';

/*
 * `db.runCommand` and `db.adminCommand` for an allowlist of commands that
 * only read. A command is checked here, in main, by its name and by every
 * field it holds, before anything is sent; anything else is refused and
 * pointed to the Shell. This is the one module where a command document
 * not written out in the code may reach the driver (an ESLint rule keeps
 * it so). Command names outside the allowlist are never logged.
 */

export type Check = (value: BsonValue) => boolean;

const isOne: Check = (value) =>
  value.type === 'boolean' ||
  ((value.type === 'int32' || value.type === 'int64' || value.type === 'double') &&
    Number(value.value) !== 0);
const isName: Check = (value) => value.type === 'string' && value.value !== '';
const isDocument: Check = (value) => value.type === 'document';
const isBoolean: Check = (value) => value.type === 'boolean';
const isCount: Check = (value) => fitsKind('count', value);
const isFlag: Check = (value) =>
  value.type === 'boolean' ||
  value.type === 'int32' ||
  value.type === 'int64' ||
  value.type === 'double';

/** The checks a command rule is made of, for the shell's command table too. */
export const checks = { isOne, isName, isDocument, isBoolean, isCount, isFlag };

export interface CommandRule {
  /** What the command's own field must hold: `1`, a collection name, … */
  value: Check;
  /** The other fields it may have, each checked. */
  fields: Readonly<Record<string, Check>>;
  /** Any other field may be a flag (serverStatus sections, getParameter names). */
  flags?: boolean;
  /** Any other field passes this check (currentOp's filter fields). */
  otherFields?: Check;
  /** Whether it takes `maxTimeMS`; Burrowly then always sets it. */
  maxTime?: boolean;
}

/** Commands an explain may wrap: reads only. */
const EXPLAINABLE: Readonly<Record<string, Check>> = {
  find: isName,
  count: isName,
  distinct: isName,
  aggregate: (value) => isName(value) || isOne(value),
};

/** An explain of a read, never of anything that writes. */
const isExplainedRead: Check = (value) => {
  if (value.type !== 'document') return false;
  const [first] = value.fields;
  if (!first) return false;
  const [name, target] = first;
  const check = Object.hasOwn(EXPLAINABLE, name) ? EXPLAINABLE[name] : undefined;
  return check !== undefined && check(target) && !mentionsWriteStage(value);
};

const getParameterValue: Check = (value) =>
  isOne(value) ||
  (value.type === 'string' && value.value === '*') ||
  (value.type === 'document' &&
    value.fields.every(([key, field]) =>
      key === 'allParameters' || key === 'showDetails'
        ? isBoolean(field)
        : key === 'setAt'
          ? field.type === 'string'
          : false,
    ));

/** The allowlist, by command name. */
export const READ_COMMANDS: Readonly<Record<string, CommandRule>> = {
  ping: { value: isOne, fields: {} },
  hello: { value: isOne, fields: {} },
  buildInfo: { value: isOne, fields: {} },
  hostInfo: { value: isOne, fields: {} },
  connectionStatus: { value: isOne, fields: { showPrivileges: isBoolean } },
  serverStatus: { value: isOne, fields: {}, flags: true },
  getParameter: { value: getParameterValue, fields: {}, flags: true },
  listCollections: {
    value: isOne,
    fields: { filter: isDocument, nameOnly: isBoolean, authorizedCollections: isBoolean },
    maxTime: true,
  },
  listIndexes: { value: isName, fields: {}, maxTime: true },
  collStats: { value: isName, fields: { scale: isCount }, maxTime: true },
  dbStats: { value: isOne, fields: { scale: isCount, freeStorage: isBoolean }, maxTime: true },
  explain: {
    value: isExplainedRead,
    fields: {
      verbosity: (value) =>
        value.type === 'string' && (VERBOSITIES as readonly string[]).includes(value.value),
    },
    maxTime: true,
  },
};

/** Fields any listed command may have. */
export const COMMON_FIELDS: Readonly<Record<string, Check>> = {
  comment: () => true,
  maxTimeMS: isCount,
  readConcern: (value) => fitsKind('readConcern', value),
};

/** The names a refusal lists, for the user. */
export const READ_COMMAND_NAMES = Object.keys(READ_COMMANDS);

function refused(): never {
  throw new UserFacingError(
    'INVALID_QUERY',
    `Script mode runs only these read-only commands: ${READ_COMMAND_NAMES.join(', ')}. Run other commands in the Shell.`,
  );
}

/** `"ping"` stands for `{ ping: 1 }`, as in the shell. */
export function commandDocument(value: BsonValue, refuse: () => never): BsonDocument {
  if (value.type === 'string') {
    return { type: 'document', fields: [[value.value, { type: 'int32', value: '1' }]] };
  }
  if (value.type === 'document') return value;
  return refuse();
}

/**
 * A command checked against its rule, field by field, as the driver sends
 * it: `maxTimeMS` no higher than `cap` (and always set when the rule takes
 * it), and any `extra` fields added after the check.
 */
export function checkedFields(
  document: BsonDocument,
  rule: CommandRule,
  cap: number,
  refuse: () => never,
  extra: Document = {},
): Document {
  const [first, ...rest] = document.fields;
  if (!first || !rule.value(first[1])) refuse();
  let maxTime = cap;
  const fields: [string, BsonValue][] = [first];
  for (const [key, field] of rest) {
    const check = Object.hasOwn(rule.fields, key)
      ? rule.fields[key]
      : Object.hasOwn(COMMON_FIELDS, key)
        ? COMMON_FIELDS[key]
        : rule.flags && isFlag(field)
          ? isFlag
          : rule.otherFields;
    if (!check || !check(field)) refuse();
    if (key === 'maxTimeMS' && 'value' in field) {
      maxTime = Math.min(cap, Math.max(1, Number(field.value)));
      continue;
    }
    if (Object.hasOwn(extra, key)) continue;
    fields.push([key, field]);
  }
  if (rule.maxTime) fields.push(['maxTimeMS', { type: 'int32', value: String(maxTime) }]);
  try {
    return { ...toDriverDocument({ type: 'document', fields }), ...extra };
  } catch (error: unknown) {
    if (!(error instanceof QueryValueError)) throw error;
    throw new UserFacingError(
      'INVALID_QUERY',
      `The command holds a value the server cannot be sent (${error.valueType}).`,
    );
  }
}

/**
 * The command a statement names, checked against the allowlist by its
 * name and every field. Returns its name (one of the allowlist's) and the
 * document to send, with `maxTimeMS` set no higher than `cap`.
 */
export function checkedCommand(value: BsonValue, cap: number): { name: string; command: Document } {
  const document = commandDocument(value, refused);
  const name = document.fields[0]?.[0] ?? '';
  const rule = Object.hasOwn(READ_COMMANDS, name) ? READ_COMMANDS[name] : undefined;
  if (!rule) refused();
  return { name, command: checkedFields(document, rule, cap, refused) };
}

/** Fields of a reply that are about the cluster, not the answer. */
const REPLY_NOISE = ['$clusterTime', 'operationTime'];

/**
 * Runs a checked command, returning its reply as canonical Extended JSON;
 * `clean` takes out what must not leave main (credentials) first.
 */
export async function runReadCommand(
  db: Db,
  command: Document,
  signal: AbortSignal,
  clean: (reply: Document) => Document = (reply) => reply,
  /** The shell's session, when the command runs in one. */
  session?: ClientSession,
): Promise<string> {
  const reply = await db.command(command, {
    ...PRESERVE_TYPES,
    signal,
    ...(session && { session }),
  });
  for (const key of REPLY_NOISE) delete reply[key];
  return BSON.EJSON.stringify(clean(reply), { relaxed: false });
}

/**
 * The profiler's level, read with `{ profile: -1 }`, which changes nothing
 * (any other level would). Kept here, with the other commands checked by
 * hand, because the write guard forbids `profile` elsewhere.
 */
export async function profilingStatus(db: Db, signal: AbortSignal): Promise<string> {
  const reply = await db.command({ profile: -1 }, { ...PRESERVE_TYPES, signal });
  const status: Document = {};
  for (const [key, value] of Object.entries(reply) as [string, unknown][]) {
    if (key !== 'ok' && !REPLY_NOISE.includes(key)) status[key] = value;
  }
  return BSON.EJSON.stringify(status, { relaxed: false });
}
