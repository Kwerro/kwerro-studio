// SPDX-License-Identifier: GPL-3.0-or-later

import { Binary, Int32, Long } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { MAX_COMMAND_TEXT } from '@burrowly/shared';
import { holdsPassword, matchOf, toOperation } from './ops-service';

describe('holdsPassword', () => {
  it('finds a password field at any depth, and user commands by name', () => {
    expect(holdsPassword({ updateUser: 'ann', pwd: 'x' })).toBe(true);
    expect(holdsPassword({ createUser: 'ann', roles: [] })).toBe(true);
    expect(holdsPassword({ insert: 'c', documents: [{ deep: { digestPassword: true } }] })).toBe(
      true,
    );
    expect(holdsPassword({ aggregate: 'c', pipeline: [{ $match: { a: [{ pwd: 1 }] } }] })).toBe(
      true,
    );
    expect(
      holdsPassword(
        new Map<string, unknown>([
          ['find', 'c'],
          ['filter', new Map([['pwd', 1]])],
        ]),
      ),
    ).toBe(true);
  });

  it('leaves other commands alone, a user command name in a value included', () => {
    expect(holdsPassword({ find: 'c', filter: { name: 'createUser' } })).toBe(false);
    expect(holdsPassword({ find: 'createUser', filter: {} })).toBe(false);
    expect(
      holdsPassword({ insert: 'c', documents: [{ data: new Binary(Buffer.from('pwd')) }] }),
    ).toBe(false);
  });

  it('treats nesting too deep to read as holding one', () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 60; i += 1) deep = { next: deep };
    expect(holdsPassword(deep)).toBe(true);
  });
});

describe('toOperation', () => {
  const base = {
    opid: new Int32(41),
    op: 'query',
    ns: 'shop.orders',
    desc: 'conn12',
    active: true,
    microsecs_running: new Long(2_500_000),
    client: '127.0.0.1:5000',
    appName: 'reporting',
    effectiveUsers: [{ user: 'ann', db: 'admin' }],
    command: {
      find: 'orders',
      filter: { email: 'ann@example.com', total: new Int32(5) },
      lsid: { id: 'x' },
      $db: 'shop',
      $clusterTime: {},
    },
    planSummary: 'COLLSCAN',
    waitingForLock: false,
  };

  it('summarises an operation, keeping the command’s values and types without session fields', () => {
    expect(toOperation(base, new Set(['ann@admin']))).toEqual({
      opid: 41,
      kind: 'query',
      namespace: 'shop.orders',
      description: 'conn12',
      active: true,
      runningMs: 2500,
      client: '127.0.0.1:5000',
      appName: 'reporting',
      users: ['ann@admin'],
      mine: true,
      burrowly: false,
      internal: false,
      commandName: 'find',
      command: '{"find":"orders","filter":{"email":"ann@example.com","total":{"$numberInt":"5"}}}',
      planSummary: 'COLLSCAN',
      waitingForLock: false,
      killPending: false,
    });
  });

  it('leaves out the whole command of anything holding a password', () => {
    const operation = toOperation(
      { ...base, command: { updateUser: 'bob', pwd: 'hunter2-marker', $db: 'admin' } },
      null,
    );
    expect(operation).toMatchObject({ commandName: 'updateUser', commandHidden: 'password' });
    expect(operation.command).toBeUndefined();
    expect(JSON.stringify(operation)).not.toContain('hunter2-marker');
    const fromCursor = toOperation(
      {
        ...base,
        op: 'getmore',
        command: { getMore: new Long(1) },
        cursor: { originatingCommand: { pwd: 'p' } },
      },
      null,
    );
    expect(fromCursor.commandHidden).toBe('password');
  });

  it('says whose it is, whether Burrowly started it, and whether the server did', () => {
    expect(toOperation(base, new Set(['bob@admin'])).mine).toBe(false);
    expect(toOperation(base, null).mine).toBe(true);
    expect(
      toOperation({ ...base, command: { find: 'o', comment: 'burrowly-script:1' } }, null).burrowly,
    ).toBe(true);
    expect(toOperation({ ...base, appName: 'Burrowly' }, null).burrowly).toBe(true);
    const system = toOperation({ opid: 3, op: 'none', desc: 'TTLMonitor', active: true }, null);
    expect(system).toMatchObject({ internal: true, kind: 'none', users: [] });
  });

  it('reads shard ids, seconds, progress, and cuts a long command', () => {
    const operation = toOperation(
      {
        opid: 's1:77',
        shard: 's1',
        op: 'command',
        secs_running: new Int32(4),
        msg: 'Index Build: scanning collection',
        progress: { done: new Long(30), total: 120 },
        command: { createIndexes: 'big', indexes: [{ name: 'x'.repeat(MAX_COMMAND_TEXT) }] },
      },
      null,
    );
    expect(operation).toMatchObject({
      opid: 's1:77',
      shard: 's1',
      runningMs: 4000,
      message: 'Index Build: scanning collection',
      progress: { done: 30, total: 120 },
      commandCut: true,
    });
    expect(operation.command).toHaveLength(MAX_COMMAND_TEXT);
  });
});

describe('matchOf', () => {
  it('leaves its own read out, and filters by namespace, kind and time', () => {
    expect(
      matchOf({ namespace: 'shop.orders', kinds: ['query', 'getmore'], minSeconds: 3 }, 'mark'),
    ).toEqual({
      $and: [
        { 'command.comment': { $ne: 'mark' } },
        { ns: 'shop.orders' },
        { op: { $in: ['query', 'getmore'] } },
        { secs_running: { $gte: 3 } },
      ],
    });
  });

  it('matches a database by its prefix, with the name escaped', () => {
    expect(matchOf({ namespace: 'a+b' }, 'm').$and).toContainEqual({ ns: { $regex: '^a\\+b\\.' } });
  });

  it('finds index builds on one collection', () => {
    expect(
      matchOf({ indexBuildsOn: { database: 'shop', collection: 'orders' } }, 'm').$and,
    ).toContainEqual({
      ns: 'shop.orders',
      $or: [{ 'command.createIndexes': { $exists: true } }, { msg: { $regex: '^Index Build' } }],
    });
  });
});
