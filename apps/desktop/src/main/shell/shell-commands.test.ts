// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, Int32, type Document } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { parseCanonical } from '@burrowly/core';
import {
  SHELL_COMMAND_NAMES,
  TypedPasswordError,
  checkShellCommand,
  passwordIdOf,
} from './shell-commands';

const evaluationId = '0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a';
const comment = `burrowly-shell:${evaluationId}`;

/** A command as the prelude sends it: canonical Extended JSON, read in main. */
const value = (command: Document) =>
  parseCanonical(BSON.EJSON.stringify(command, { relaxed: false }));

const check = (command: Document, readOnly = false) =>
  checkShellCommand(value(command), { readOnly, evaluationId, maxTimeMS: 30_000 });

/** A first field each command's rule takes. */
const FIRST_VALUES: unknown[] = [
  new Int32(1),
  'people',
  'shell.people',
  'global',
  { find: 'people' },
];

function sendable(name: string): Document | undefined {
  for (const first of FIRST_VALUES) {
    try {
      check({ [name]: first });
      return { [name]: first };
    } catch {
      // Try the next kind of value.
    }
  }
  return undefined;
}

const WRITES = [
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
  'createUser',
  'updateUser',
  'dropUser',
  'grantRolesToUser',
  'revokeRolesFromUser',
  'createRole',
  'updateRole',
  'dropRole',
  'grantPrivilegesToRole',
  'revokePrivilegesFromRole',
  'grantRolesToRole',
  'revokeRolesFromRole',
];

describe('the shell command table', () => {
  it('sends every read command, with the shell’s comment', () => {
    const reads = SHELL_COMMAND_NAMES.filter(
      (name) => !WRITES.includes(name) && name !== 'profile',
    );
    for (const name of reads) {
      const command = sendable(name);
      expect(command, name).toBeDefined();
      const checked = check(command ?? {});
      expect(checked, name).toMatchObject({ name, category: 'read' });
      expect(checked.command['comment'], name).toBe(comment);
    }
  });

  it('refuses a field a read command does not take', () => {
    // serverStatus and getParameter take any flag; currentOp takes any filter.
    const strict = SHELL_COMMAND_NAMES.filter(
      (name) =>
        !WRITES.includes(name) &&
        !['serverStatus', 'getParameter', 'currentOp', 'profile'].includes(name),
    );
    for (const name of strict) {
      const command = sendable(name) ?? {};
      expect(() => check({ ...command, sneaky: { $where: 'x' } }), name).toThrow(
        /a field is not one/,
      );
    }
  });

  it('caps the time limit, and replaces a comment of the user’s', () => {
    const lowered = check({ find: 'people', maxTimeMS: 50, comment: 'mine' }).command;
    expect(lowered).toMatchObject({ find: 'people', comment });
    expect(Number(lowered['maxTimeMS'])).toBe(50);
    expect(Number(check({ find: 'people', maxTimeMS: 999_999 }).command['maxTimeMS'])).toBe(30_000);
    expect(Number(check({ dbStats: 1 }).command['maxTimeMS'])).toBe(30_000);
  });

  it('refuses writes on read-only connections, before anything is sent', () => {
    for (const name of WRITES) {
      expect(() => check({ [name]: 'people' }, true), name).toThrow(
        expect.objectContaining({ code: 'READ_ONLY' }) as Error,
      );
      expect(check({ [name]: 'people' }).category, name).toBe('write');
    }
  });

  it('tells reads from writes where one command does both', () => {
    expect(check({ profile: -1 }, true).category).toBe('read');
    expect(() => check({ profile: 1 }, true)).toThrow(/read-only/);
    expect(
      check({ aggregate: 'people', pipeline: [{ $match: {} }], cursor: {} }, true).category,
    ).toBe('read');
    expect(() =>
      check(
        {
          aggregate: 'people',
          pipeline: [{ $lookup: { from: 'x', pipeline: [{ $out: 'y' }], as: 'z' } }],
        },
        true,
      ),
    ).toThrow(/read-only/);
    expect(() => check({ explain: { delete: 'people', deletes: [] } })).toThrow();
  });

  it('refuses commands not in the table', () => {
    expect(() => check({ fsync: 1 })).toThrow(/does not run this command/);
    expect(() => check({ shutdown: 1 })).toThrow(/does not run this command/);
  });

  describe('user and role commands', () => {
    const roles = ['read', { role: 'readWrite', db: 'app' }];
    const privileges = [{ resource: { db: 'app', collection: '' }, actions: ['find'] }];

    it.each<[Document, 'name' | 'yes' | undefined]>([
      [{ createUser: 'ann', roles }, undefined],
      [{ updateUser: 'ann', customData: { team: 1 } }, undefined],
      [{ updateUser: 'ann', mechanisms: ['SCRAM-SHA-256'] }, undefined],
      [{ updateUser: 'ann', roles }, 'yes'],
      [{ updateUser: 'ann', authenticationRestrictions: [{ clientSource: ['::1'] }] }, 'yes'],
      [{ dropUser: 'ann' }, 'name'],
      [{ grantRolesToUser: 'ann', roles }, undefined],
      [{ revokeRolesFromUser: 'ann', roles }, 'yes'],
      [{ createRole: 'r', privileges, roles }, undefined],
      [{ updateRole: 'r', privileges }, 'yes'],
      [{ updateRole: 'r', writeConcern: { w: 1 } }, undefined],
      [{ dropRole: 'r' }, 'name'],
      [{ grantPrivilegesToRole: 'r', privileges }, undefined],
      [{ revokePrivilegesFromRole: 'r', privileges }, 'yes'],
      [{ grantRolesToRole: 'r', roles }, undefined],
      [{ revokeRolesFromRole: 'r', roles }, 'yes'],
    ])('checks %j, and how it asks', (command, asks) => {
      const checked = check(command);
      expect(checked.category).toBe('write');
      expect(checked.user).toEqual({ asks });
      expect(checked.command).toMatchObject({ comment, maxTimeMS: new Int32(30_000) });
      expect(() => check(command, true)).toThrow(/read-only/);
    });

    it('refuses fields and values the table does not list', () => {
      expect(() => check({ createUser: 'ann', roles: [], digestPassword: false })).toThrow(
        /a field is not one/,
      );
      expect(() => check({ createUser: 'ann', roles: 'read' })).toThrow(/a field is not one/);
      expect(() => check({ createUser: '', roles: [] })).toThrow(/a field is not one/);
      expect(() => check({ dropUser: 'ann', roles: [] })).toThrow(/a field is not one/);
      expect(() => check({ grantPrivilegesToRole: 'r', privileges: ['find'] })).toThrow(
        /a field is not one/,
      );
    });

    it('refuses a typed password on every connection, without repeating it', () => {
      for (const command of [
        { createUser: 'ann', pwd: 'hunter2', roles: [] },
        { updateUser: 'ann', pwd: 'hunter2' },
        { updateUser: 'ann', pwd: { nested: 'hunter2' } },
        { updateUser: 'ann', pwd: { $burrowlyPassword: 'id', more: 'hunter2' } },
        { updateUser: 'ann', pwd: { $burrowlyPassword: 1 } },
        { dropUser: 'ann', pwd: 'hunter2' },
      ]) {
        for (const readOnly of [false, true]) {
          expect(() => check(command, readOnly)).toThrow(TypedPasswordError);
          expect(() => check(command, readOnly)).not.toThrow(/hunter2/);
        }
      }
    });

    it('takes the id of a password from passwordPrompt(), only where a password goes', () => {
      const pwd = { $burrowlyPassword: 'the-id' };
      for (const command of [
        { createUser: 'ann', pwd, roles: [] },
        { updateUser: 'ann', pwd },
      ]) {
        const checked = check(command);
        expect(passwordIdOf(checked.command)).toBe('the-id');
        expect(() => check(command, true)).toThrow(/read-only/);
      }
      expect(() => check({ dropUser: 'ann', pwd })).toThrow(/a field is not one/);
      expect(() => check({ grantRolesToUser: 'ann', roles: [], pwd })).toThrow(
        /a field is not one/,
      );
      expect(passwordIdOf(check({ dropUser: 'ann' }).command)).toBeUndefined();
    });

    it('never drops every user or role at once', () => {
      expect(() => check({ dropAllUsersFromDatabase: 1 })).toThrow(/one at a time/);
      expect(() => check({ dropAllRolesFromDatabase: 1 })).toThrow(/one at a time/);
    });
  });

  it('never asks for credentials, and takes them out of a reply', () => {
    expect(() => check({ usersInfo: 1, showCredentials: true })).toThrow(/a field is not one/);
    const { clean } = check({ usersInfo: { user: 'ann', db: 'admin' } });
    expect(
      clean?.({ users: [{ user: 'ann', credentials: { 'SCRAM-SHA-256': {} } }], ok: 1 }),
    ).toEqual({ users: [{ user: 'ann' }], ok: 1 });
    expect(check({ rolesInfo: 1, showPrivileges: 'asUserFragment' }).name).toBe('rolesInfo');
  });

  it('takes a command name alone, as the shell does', () => {
    const { name, command } = checkShellCommand(
      { type: 'string', value: 'ping' },
      { readOnly: true, evaluationId, maxTimeMS: 30_000 },
    );
    expect(name).toBe('ping');
    expect(Object.keys(command)).toEqual(['ping', 'comment']);
    expect(Number(command['ping'])).toBe(1);
  });
});
