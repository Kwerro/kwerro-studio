// SPDX-License-Identifier: GPL-3.0-or-later

import type { Document } from 'mongodb';
import { fitsKind, mentionsWriteStage, type BsonDocument, type BsonValue } from '@burrowly/core';
import { SHELL_PASSWORD_FIELD } from '@burrowly/shared';
import { UserFacingError } from '../ipc/user-facing-error';
import {
  READ_COMMANDS,
  checkedFields,
  checks,
  commandDocument,
  type Check,
  type CommandRule,
} from '../script/run-command';

/*
 * The shell's command table: every command `db.runCommand`, `db.adminCommand`
 * and the helpers built on them may send. Each is listed with its category
 * and a check for every field it may hold:
 *
 * - read: Script mode's read commands, and more that only read (replica
 *   set and sharding status, logs, users and roles without credentials, …).
 *   Sent once checked, with the shell's time limit and comment.
 * - write: commands that change data, users, roles or the deployment.
 *   Refused on read-only connections before anything is sent; on others they
 *   run through WriteService.
 * - anything else is refused, on every connection.
 *
 * The checked document is sent by run-command.ts, the one module that may
 * send a command not written out in the code. Command names outside the
 * table are never logged.
 */

export type ShellCommandCategory = 'read' | 'write';

/** How a user or role command is confirmed: by typing the name, or with a yes. */
export type UserCommandConfirm = 'name' | 'yes';

interface ShellCommandRule extends CommandRule {
  category: ShellCommandCategory | ((command: BsonDocument) => ShellCommandCategory);
  /** Takes out of the reply what must never leave main. */
  clean?: (reply: Document) => Document;
  /** A user or role command, with what it asks the user first, if anything. */
  user?: { asks: (command: BsonDocument) => UserCommandConfirm | undefined };
}

const { isOne, isName, isDocument, isBoolean, isCount, isFlag } = checks;

const isString: Check = (value) => value.type === 'string';
const isAnything: Check = () => true;
const isDocuments: Check = (value) =>
  value.type === 'array' && value.items.every((item) => item.type === 'document');
const isStrings: Check = (value) =>
  value.type === 'array' && value.items.every((item) => item.type === 'string');
const isHint: Check = (value) => fitsKind('hint', value);
/** Roles to give or take: a name, or `{ role, db }`. */
const isRoles: Check = (value) =>
  value.type === 'array' &&
  value.items.every((item) => item.type === 'string' || item.type === 'document');
/** A user or role, as usersInfo and rolesInfo name them: 1, a name, a document, or a list. */
const isPrincipals: Check = (value) =>
  isOne(value) ||
  value.type === 'string' ||
  value.type === 'document' ||
  (value.type === 'array' &&
    value.items.every((item) => item.type === 'string' || item.type === 'document'));

/** Fields of user and role documents that must never leave main. */
const CREDENTIAL_FIELDS = ['credentials'];

function withoutCredentials(list: string): (reply: Document) => Document {
  return (reply) => {
    const entries = reply[list] as unknown;
    if (!Array.isArray(entries)) return reply;
    return {
      ...reply,
      [list]: entries.map((entry: Document) => {
        const copy = { ...entry };
        for (const field of CREDENTIAL_FIELDS) delete copy[field];
        return copy;
      }),
    };
  };
}

const read = (rule: CommandRule): ShellCommandRule => ({ ...rule, category: 'read' });

/** `{ profile: -1 }` reads the profiler's level; any other level changes it. */
const profileCategory = (command: BsonDocument): ShellCommandCategory => {
  const level = command.fields[0]?.[1];
  return level && 'value' in level && Number(level.value) === -1 ? 'read' : 'write';
};

/** An aggregate whose pipeline writes ($out, $merge) is a write. */
const aggregateCategory = (command: BsonDocument): ShellCommandCategory =>
  command.fields.some(([key, value]) => key === 'pipeline' && mentionsWriteStage(value))
    ? 'write'
    : 'read';

const READS: Readonly<Record<string, ShellCommandRule>> = {
  ...Object.fromEntries(Object.entries(READ_COMMANDS).map(([name, rule]) => [name, read(rule)])),
  isMaster: read({ value: isOne, fields: {} }),
  ismaster: read({ value: isOne, fields: {} }),
  whatsmyuri: read({ value: isOne, fields: {} }),
  listCommands: read({ value: isOne, fields: {} }),
  lockInfo: read({ value: isOne, fields: {} }),
  top: read({ value: isOne, fields: {} }),
  getCmdLineOpts: read({ value: isOne, fields: {} }),
  getLog: read({ value: isString, fields: {} }),
  getDefaultRWConcern: read({ value: isOne, fields: { inMemory: isBoolean } }),
  connPoolStats: read({ value: isOne, fields: {} }),
  listDatabases: read({
    value: isOne,
    fields: { filter: isDocument, nameOnly: isBoolean, authorizedDatabases: isBoolean },
    maxTime: true,
  }),
  replSetGetStatus: read({ value: isOne, fields: { initialSync: isFlag } }),
  replSetGetConfig: read({ value: isOne, fields: { commitmentStatus: isBoolean } }),
  getShardMap: read({ value: isOne, fields: {} }),
  listShards: read({ value: isOne, fields: { filter: isDocument } }),
  balancerStatus: read({ value: isOne, fields: {} }),
  // Its other fields filter the operations listed: a query, which only reads.
  currentOp: read({
    value: (value) => isOne(value) || value.type === 'boolean',
    fields: { $all: isBoolean, $ownOps: isBoolean },
    otherFields: isAnything,
  }),
  dbHash: read({ value: isOne, fields: { collections: isStrings }, maxTime: true }),
  dataSize: read({
    value: isName,
    fields: { keyPattern: isDocument, min: isDocument, max: isDocument, estimate: isBoolean },
    maxTime: true,
  }),
  find: read({
    value: isName,
    fields: {
      filter: isDocument,
      projection: isDocument,
      sort: isDocument,
      skip: isCount,
      limit: isCount,
      batchSize: isCount,
      singleBatch: isBoolean,
      hint: isHint,
      collation: isDocument,
      min: isDocument,
      max: isDocument,
      returnKey: isBoolean,
      showRecordId: isBoolean,
      allowDiskUse: isBoolean,
      let: isDocument,
    },
    maxTime: true,
  }),
  count: read({
    value: isName,
    fields: {
      query: isDocument,
      skip: isCount,
      limit: isCount,
      hint: isHint,
      collation: isDocument,
    },
    maxTime: true,
  }),
  distinct: read({
    value: isName,
    fields: { key: isString, query: isDocument, hint: isHint, collation: isDocument },
    maxTime: true,
  }),
  usersInfo: {
    value: isPrincipals,
    // Never `showCredentials`: credentials are taken out of the reply too.
    fields: {
      showCustomData: isBoolean,
      showPrivileges: isBoolean,
      showAuthenticationRestrictions: isBoolean,
      filter: isDocument,
    },
    category: 'read',
    clean: withoutCredentials('users'),
  },
  rolesInfo: {
    value: isPrincipals,
    fields: {
      showPrivileges: (value) =>
        isBoolean(value) || (value.type === 'string' && value.value === 'asUserFragment'),
      showBuiltinRoles: isBoolean,
      showAuthenticationRestrictions: isBoolean,
    },
    category: 'read',
    clean: withoutCredentials('roles'),
  },
};

/** Commands that change data or the deployment, run through WriteService (shell-writes.ts). */
const WRITES: Readonly<Record<string, ShellCommandRule>> = {
  aggregate: {
    value: (value) => isName(value) || isOne(value),
    fields: {
      pipeline: isDocuments,
      cursor: isDocument,
      allowDiskUse: isBoolean,
      collation: isDocument,
      hint: isHint,
      let: isDocument,
      bypassDocumentValidation: isBoolean,
    },
    maxTime: true,
    category: aggregateCategory,
  },
  profile: {
    value: (value) =>
      isFlag(value) && 'value' in value && [-1, 0, 1, 2].includes(Number(value.value)),
    fields: { slowms: isCount, sampleRate: isFlag, filter: isDocument },
    category: profileCategory,
  },
  ...Object.fromEntries(
    [
      'insert',
      'update',
      'delete',
      'findAndModify',
      'findandmodify',
      'create',
      'drop',
      'dropDatabase',
      'createIndexes',
      'dropIndexes',
      'renameCollection',
      'collMod',
      'killOp',
      'validate',
      'createSearchIndexes',
      'updateSearchIndex',
      'dropSearchIndex',
    ].map((name) => [
      name,
      { value: isAnything, fields: {}, otherFields: isAnything, category: 'write' } as const,
    ]),
  ),
};

const byName = (): UserCommandConfirm => 'name';
const withYes = (): UserCommandConfirm => 'yes';
/** An update naming these replaces the whole list, so access may be lost. */
const replacesAccess = (command: BsonDocument): UserCommandConfirm | undefined =>
  command.fields.some(([key]) =>
    ['roles', 'privileges', 'authenticationRestrictions'].includes(key),
  )
    ? 'yes'
    : undefined;

const userCommand = (
  fields: Readonly<Record<string, Check>>,
  asks: (command: BsonDocument) => UserCommandConfirm | undefined = () => undefined,
): ShellCommandRule => ({
  value: isName,
  fields: { ...fields, writeConcern: isDocument },
  maxTime: true,
  category: 'write',
  user: { asks },
});

/** A `pwd` as the prelude sends one from `passwordPrompt()`: an id, never a password. */
const isPasswordHandle: Check = (value) => {
  if (value.type !== 'document' || value.fields.length !== 1) return false;
  const [field] = value.fields;
  return field?.[0] === SHELL_PASSWORD_FIELD && field[1].type === 'string';
};

/** The id in a checked command's `pwd`, if it has one. */
export function passwordIdOf(command: Document): string | undefined {
  const pwd = command['pwd'] as Record<string, unknown> | undefined;
  const id = pwd?.[SHELL_PASSWORD_FIELD];
  return typeof id === 'string' ? id : undefined;
}

/** A password typed into the shell: refused, and its input taken back out of history. */
export class TypedPasswordError extends UserFacingError {
  constructor(name: string) {
    super(
      'INVALID_QUERY',
      `${name} was not sent: the shell takes a password only from passwordPrompt(), so it is never in what you type. For example, pwd: passwordPrompt().`,
    );
  }
}

const USER_FIELDS = {
  pwd: isPasswordHandle,
  customData: isDocument,
  roles: isRoles,
  authenticationRestrictions: isDocuments,
  mechanisms: isStrings,
};
const ROLE_FIELDS = {
  privileges: isDocuments,
  roles: isRoles,
  authenticationRestrictions: isDocuments,
};

/**
 * User and role commands, run through WriteService. `digestPassword` is left
 * out: the server would then take a digest made here instead of a password.
 */
const USER_COMMANDS: Readonly<Record<string, ShellCommandRule>> = {
  createUser: userCommand(USER_FIELDS),
  updateUser: userCommand(USER_FIELDS, replacesAccess),
  dropUser: userCommand({}, byName),
  grantRolesToUser: userCommand({ roles: isRoles }),
  revokeRolesFromUser: userCommand({ roles: isRoles }, withYes),
  createRole: userCommand(ROLE_FIELDS),
  updateRole: userCommand(ROLE_FIELDS, replacesAccess),
  dropRole: userCommand({}, byName),
  grantPrivilegesToRole: userCommand({ privileges: isDocuments }),
  revokePrivilegesFromRole: userCommand({ privileges: isDocuments }, withYes),
  grantRolesToRole: userCommand({ roles: isRoles }),
  revokeRolesFromRole: userCommand({ roles: isRoles }, withYes),
};

/** Refused on every connection, with the way to do the same one at a time. */
const DROPS_EVERYTHING = new Set(['dropAllUsersFromDatabase', 'dropAllRolesFromDatabase']);

const TABLE: Readonly<Record<string, ShellCommandRule>> = {
  ...READS,
  ...WRITES,
  ...USER_COMMANDS,
};

/** The command names the shell knows, for tests and messages. */
export const SHELL_COMMAND_NAMES = Object.keys(TABLE);

/** The comment on every operation of an input, by which Stop finds them on the server. */
export const shellComment = (evaluationId: string): string => `burrowly-shell:${evaluationId}`;

export interface CheckedShellCommand {
  /** One of the table's names. */
  name: string;
  category: ShellCommandCategory;
  /** The document to send, for a read. */
  command: Document;
  clean?: (reply: Document) => Document;
  /** For a user or role command: that it is one, and how it is confirmed, if it is. */
  user?: { asks: UserCommandConfirm | undefined };
}

/**
 * A command checked against the shell's table. Refuses one not in the table,
 * one with a field its rule does not allow, and a write on a read-only
 * connection, all before anything is sent.
 */
export function checkShellCommand(
  value: BsonValue,
  options: { readOnly: boolean; evaluationId: string; maxTimeMS: number },
): CheckedShellCommand {
  const unknown = (): never => {
    throw new UserFacingError(
      'INVALID_QUERY',
      'The shell does not run this command. It runs the commands in its table: see the shell’s help.',
    );
  };
  const document = commandDocument(value, unknown);
  const name = document.fields[0]?.[0] ?? '';
  if (DROPS_EVERYTHING.has(name)) {
    throw new UserFacingError(
      'INVALID_QUERY',
      `The shell does not run ${name}, which removes everything at once. Drop them one at a time with dropUser or dropRole.`,
    );
  }
  const rule = Object.hasOwn(TABLE, name) ? TABLE[name] : undefined;
  if (!rule) return unknown();
  // Before the read-only check, so such an input leaves history on every connection.
  const pwd = rule.user && document.fields.find(([key]) => key === 'pwd')?.[1];
  if (pwd && !isPasswordHandle(pwd)) throw new TypedPasswordError(name);
  const category = typeof rule.category === 'function' ? rule.category(document) : rule.category;
  if (category === 'write' && options.readOnly) {
    throw new UserFacingError(
      'READ_ONLY',
      `This connection is read-only, and ${name} changes data or the deployment, so it was not sent.`,
    );
  }
  const invalid = (): never => {
    throw new UserFacingError(
      'INVALID_QUERY',
      `${name}: a field is not one the shell sends, or holds a value it does not take.`,
    );
  };
  const command = checkedFields(document, rule, options.maxTimeMS, invalid, {
    comment: shellComment(options.evaluationId),
  });
  return {
    name,
    category,
    command,
    ...(rule.clean && { clean: rule.clean }),
    ...(rule.user && { user: { asks: rule.user.asks(document) } }),
  };
}
