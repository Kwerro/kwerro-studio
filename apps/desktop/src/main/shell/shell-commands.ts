// SPDX-License-Identifier: GPL-3.0-or-later

import type { Document } from 'mongodb';
import { fitsKind, mentionsWriteStage, type BsonDocument, type BsonValue } from '@burrowly/core';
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
 * - write: commands that change data or the deployment. Refused on
 *   read-only connections before anything is sent; on others they run
 *   through WriteService (Milestone 7, slice 6).
 * - anything else is refused, on every connection, including user and role
 *   changes (Milestone 7.5).
 *
 * The checked document is sent by run-command.ts, the one module that may
 * send a command not written out in the code. Command names outside the
 * table are never logged.
 */

export type ShellCommandCategory = 'read' | 'write';

interface ShellCommandRule extends CommandRule {
  category: ShellCommandCategory | ((command: BsonDocument) => ShellCommandCategory);
  /** Takes out of the reply what must never leave main. */
  clean?: (reply: Document) => Document;
}

const { isOne, isName, isDocument, isBoolean, isCount, isFlag } = checks;

const isString: Check = (value) => value.type === 'string';
const isAnything: Check = () => true;
const isDocuments: Check = (value) =>
  value.type === 'array' && value.items.every((item) => item.type === 'document');
const isStrings: Check = (value) =>
  value.type === 'array' && value.items.every((item) => item.type === 'string');
const isHint: Check = (value) => fitsKind('hint', value);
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

/** User and role changes: Milestone 7.5. */
const USER_MANAGEMENT = new Set([
  'createUser',
  'updateUser',
  'dropUser',
  'dropAllUsersFromDatabase',
  'grantRolesToUser',
  'revokeRolesFromUser',
  'createRole',
  'updateRole',
  'dropRole',
  'dropAllRolesFromDatabase',
  'grantPrivilegesToRole',
  'revokePrivilegesFromRole',
  'grantRolesToRole',
  'revokeRolesFromRole',
]);

const TABLE: Readonly<Record<string, ShellCommandRule>> = { ...READS, ...WRITES };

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
  if (USER_MANAGEMENT.has(name)) {
    throw new UserFacingError(
      'INVALID_QUERY',
      `${name} changes users or roles, which the shell does not do yet: user management is planned for a later version.`,
    );
  }
  const rule = Object.hasOwn(TABLE, name) ? TABLE[name] : undefined;
  if (!rule) return unknown();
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
  return { name, category, command, ...(rule.clean && { clean: rule.clean }) };
}
