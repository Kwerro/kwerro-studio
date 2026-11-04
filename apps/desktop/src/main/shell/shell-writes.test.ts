// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest';
import { parseScriptStatement } from '@burrowly/core';
import type { ScriptWriteRunResponse } from '@burrowly/shared';
import {
  commandAsStatement,
  runUserCommand,
  shellWriteResult,
  statementText,
  type ConfirmAnswer,
  type ShellWriteContext,
} from './shell-writes';

const int = (value: number) => `{"$numberInt":"${value}"}`;

describe('statementText', () => {
  it('writes a call Script mode reads, with every type kept', () => {
    const text = statementText('odd "name"', 'insertOne', [
      `{"n":${int(1)},"big":{"$numberLong":"9007199254740993"}}`,
    ]);
    expect(text).toBe(
      'db.getCollection("odd \\"name\\"").insertOne({"n":{"$numberInt":"1"},"big":{"$numberLong":"9007199254740993"}})',
    );
    const parsed = parseScriptStatement(text);
    expect(parsed.ok && parsed.value.operation).toBe('insertOne');
    expect(parsed.ok && parsed.value.args.document?.value).toMatchObject({
      fields: [
        ['n', { type: 'int32', value: '1' }],
        ['big', { type: 'int64', value: '9007199254740993' }],
      ],
    });
    expect(statementText(null, 'dropDatabase', [])).toBe('db.dropDatabase()');
  });

  it('takes each argument as exactly one JSON value, never more text', () => {
    expect(() => statementText('c', 'insertOne', ['{}), db.c.drop('])).toThrow(
      'An argument of the write could not be read.',
    );
    expect(statementText('c', 'deleteOne', [' { "a" : 1 } '])).toBe(
      'db.getCollection("c").deleteOne({"a":1})',
    );
  });
});

describe('commandAsStatement', () => {
  const as = (name: string, command: unknown, database = 'app') =>
    commandAsStatement(name, JSON.stringify(command), database);

  it('runs write commands as the methods that do the same', () => {
    expect(as('insert', { insert: 'c', documents: [{ a: 1 }], ordered: false }).statement).toBe(
      'db.getCollection("c").insertMany([{"a":1}], {"ordered":false})',
    );
    expect(
      as('delete', {
        delete: 'c',
        deletes: [
          { q: { a: 1 }, limit: { $numberInt: '1' } },
          { q: {}, limit: 0 },
        ],
      }).statement,
    ).toBe(
      'db.getCollection("c").bulkWrite([{"deleteOne":{"filter":{"a":1}}},{"deleteMany":{"filter":{}}}], {})',
    );
    expect(
      as('update', {
        update: 'c',
        updates: [
          { q: { a: 1 }, u: { $set: { b: 1 } }, multi: true },
          { q: { a: 2 }, u: { b: 2 } },
        ],
      }).statement,
    ).toBe(
      'db.getCollection("c").bulkWrite([{"updateMany":{"filter":{"a":1},"update":{"$set":{"b":1}}}},{"replaceOne":{"filter":{"a":2},"replacement":{"b":2}}}], {})',
    );
    expect(as('create', { create: 'v', viewOn: 'c', pipeline: [] }).statement).toBe(
      'db.createView("v", "c", [], {})',
    );
    expect(as('dropIndexes', { dropIndexes: 'c', index: '*' })).toMatchObject({ alwaysAsk: true });
    expect(as('dropIndexes', { dropIndexes: 'c', index: 'a_1' })).toMatchObject({
      alwaysAsk: false,
    });
    expect(
      as('renameCollection', { renameCollection: 'app.a', to: 'app.b' }, 'admin'),
    ).toMatchObject({
      database: 'app',
      collection: 'a',
      statement: 'db.getCollection("a").renameCollection("b")',
    });
    expect(as('collMod', { collMod: 'c', index: { name: 'a_1', hidden: true } }).statement).toBe(
      'db.getCollection("c").hideIndex("a_1")',
    );
  });

  it('refuses forms it cannot run as one method', () => {
    expect(() => as('renameCollection', { renameCollection: 'a.x', to: 'b.x' })).toThrow(
      /within one database/,
    );
    expect(() => as('collMod', { collMod: 'c', validator: {} })).toThrow(/hideIndex/);
    expect(() =>
      as('createIndexes', { createIndexes: 'c', indexes: [{ key: { a: 1 } }, { key: { b: 1 } }] }),
    ).toThrow(/createIndex\(\) for each index/);
  });
});

describe('shellWriteResult', () => {
  const response = (overrides: Partial<ScriptWriteRunResponse>): ScriptWriteRunResponse => ({
    operation: 'insertOne',
    target: { database: 'app', collection: 'c' },
    counts: {},
    ids: [],
    moreIds: false,
    ...overrides,
  });

  it('returns what mongosh returns', () => {
    expect(JSON.parse(shellWriteResult(response({ ids: [int(7)] })))).toEqual({
      acknowledged: true,
      insertedId: { $numberInt: '7' },
    });
    expect(
      JSON.parse(shellWriteResult(response({ operation: 'deleteMany', counts: { deleted: 3 } }))),
    ).toEqual({ acknowledged: true, deletedCount: { $numberInt: '3' } });
    expect(
      JSON.parse(
        shellWriteResult(
          response({
            operation: 'findOneAndDelete',
            returned: { document: '{"a":1}', when: 'before' },
          }),
        ),
      ),
    ).toEqual({ a: 1 });
    expect(shellWriteResult(response({ operation: 'drop' }))).toBe('true');
    expect(
      JSON.parse(
        shellWriteResult(
          response({ operation: 'createIndexes', indexes: [{ name: 'a_1', change: 'created' }] }),
        ),
      ),
    ).toEqual(['a_1']);
  });
});

describe('runUserCommand', () => {
  const setup = (answer: ConfirmAnswer) => {
    const userCommand = vi.fn(() => Promise.resolve());
    const confirm = vi.fn(() => Promise.resolve(answer));
    const stopInput = vi.fn();
    const passwords = new Map([['the-id', 'hunter2']]);
    const context = {
      connectionId: 'c',
      writes: { userCommand },
      confirm,
      stopInput,
      takePassword: (id: string) => {
        const password = passwords.get(id);
        passwords.delete(id);
        return password;
      },
      passwordGate: { sendingPassword: (send: () => Promise<void>) => send() },
      signal: new AbortController().signal,
    } as unknown as ShellWriteContext;
    return { context, userCommand, confirm, stopInput, passwords };
  };
  const dropUser = {
    name: 'dropUser',
    category: 'write',
    command: { dropUser: 'ann', comment: 'c' },
    user: { asks: 'name' },
  } as const;

  it('runs what does not ask at once, and says ok', async () => {
    const { context, userCommand, confirm } = setup({ confirmed: false });
    const command = { grantRolesToUser: 'ann', roles: [] };
    const checked = {
      name: 'grantRolesToUser',
      category: 'write',
      command,
      user: { asks: undefined },
    } as const;
    await expect(runUserCommand(context, 'app', checked)).resolves.toEqual({
      ok: true,
      ejson: `{"ok":${int(1)}}`,
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(userCommand).toHaveBeenCalledWith('c', 'app', 'grantRolesToUser', command);
  });

  it('runs a drop once its name is typed, telling the user only what it changes', async () => {
    const { context, userCommand, confirm } = setup({ confirmed: true, confirmation: 'ann' });
    await runUserCommand(context, 'app', dropUser);
    expect(confirm).toHaveBeenCalledWith({
      kind: 'user',
      operation: 'dropUser',
      name: 'ann',
      database: 'app',
      by: 'name',
    });
    expect(userCommand).toHaveBeenCalledOnce();
  });

  it('sends nothing for the wrong name', async () => {
    const { context, userCommand } = setup({ confirmed: true, confirmation: 'bob' });
    await expect(runUserCommand(context, 'app', dropUser)).rejects.toThrow(
      'Type the name, ann, to confirm.',
    );
    expect(userCommand).not.toHaveBeenCalled();
  });

  const createUser = {
    name: 'createUser',
    category: 'write',
    command: { createUser: 'ann', pwd: { $burrowlyPassword: 'the-id' }, roles: [] },
    user: { asks: undefined },
  } as const;

  it('puts the password in the command last, keeping the fields in order', async () => {
    const { context, userCommand } = setup({ confirmed: false });
    await runUserCommand(context, 'app', createUser);
    const sent = (userCommand.mock.calls as unknown[][])[0]?.[3] as Record<string, unknown>;
    expect(Object.entries(sent)).toEqual([
      ['createUser', 'ann'],
      ['pwd', 'hunter2'],
      ['roles', []],
    ]);
  });

  it('takes a password once, and sends nothing for an id it does not hold', async () => {
    const { context, userCommand } = setup({ confirmed: false });
    await runUserCommand(context, 'app', createUser);
    await expect(runUserCommand(context, 'app', createUser)).rejects.toThrow('works once');
    expect(userCommand).toHaveBeenCalledOnce();
  });

  it('keeps a password it did not use out of what it asks', async () => {
    const { context, passwords, confirm, userCommand } = setup({ confirmed: false });
    const update = {
      name: 'updateUser',
      category: 'write',
      command: { updateUser: 'ann', pwd: { $burrowlyPassword: 'the-id' }, roles: [] },
      user: { asks: 'yes' },
    } as const;
    await expect(runUserCommand(context, 'app', update)).rejects.toThrow('was cancelled');
    expect(JSON.stringify(confirm.mock.calls)).not.toContain('hunter2');
    expect(userCommand).not.toHaveBeenCalled();
    expect(passwords.size).toBe(1);
  });

  it('stops the input on Cancel, sending nothing', async () => {
    const { context, userCommand, stopInput } = setup({ confirmed: false });
    await expect(runUserCommand(context, 'app', dropUser)).rejects.toThrow('was cancelled');
    expect(stopInput).toHaveBeenCalledOnce();
    expect(userCommand).not.toHaveBeenCalled();
  });
});
