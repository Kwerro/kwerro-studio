// SPDX-License-Identifier: GPL-3.0-or-later

import { Int32 } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { parseQueryValue } from '@burrowly/core';
import { checkedCommand } from './run-command';

/** The command as the parser reads it from the statement. */
function command(text: string) {
  const parsed = parseQueryValue(text);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return checkedCommand(parsed.value, 30_000);
}

describe('checkedCommand', () => {
  it.each([
    ['{ ping: 1 }', 'ping'],
    ['"ping"', 'ping'],
    ['{ hello: 1 }', 'hello'],
    ['{ buildInfo: 1 }', 'buildInfo'],
    ['{ hostInfo: 1 }', 'hostInfo'],
    ['{ connectionStatus: 1, showPrivileges: true }', 'connectionStatus'],
    ['{ serverStatus: 1, repl: 0, metrics: false }', 'serverStatus'],
    ['{ getParameter: 1, featureCompatibilityVersion: 1 }', 'getParameter'],
    ['{ getParameter: "*" }', 'getParameter'],
    ['{ getParameter: { allParameters: true, showDetails: true } }', 'getParameter'],
    ['{ listCollections: 1, filter: { type: "view" }, nameOnly: true }', 'listCollections'],
    ['{ listIndexes: "users" }', 'listIndexes'],
    ['{ collStats: "users", scale: 1024 }', 'collStats'],
    ['{ dbStats: 1, scale: 1024, freeStorage: true }', 'dbStats'],
    ['{ explain: { find: "users", filter: { a: 1 } }, verbosity: "executionStats" }', 'explain'],
    ['{ explain: { aggregate: "users", pipeline: [{ $match: {} }], cursor: {} } }', 'explain'],
    ['{ explain: { count: "users", query: {} } }', 'explain'],
    ['{ explain: { distinct: "users", key: "a" } }', 'explain'],
    ['{ ping: 1, comment: "mine" }', 'ping'],
  ])('allows %s', (text, name) => {
    expect(command(text).name).toBe(name);
  });

  it.each([
    // Not on the allowlist.
    '{ drop: "users" }',
    '{ insert: "users", documents: [{}] }',
    '{ update: "users", updates: [] }',
    '{ delete: "users", deletes: [] }',
    '{ findAndModify: "users", remove: true }',
    '{ createUser: "eve", pwd: "x", roles: [] }',
    '{ usersInfo: 1, showCredentials: true }',
    '{ setParameter: 1, logLevel: 5 }',
    '{ profile: 2 }',
    '{ killOp: 1, op: 12 }',
    '{ shutdown: 1 }',
    '{ eval: "1" }',
    '{ aggregate: "users", pipeline: [], cursor: {} }',
    '{ isMaster: 1 }',
    '"drop"',
    // Listed, with fields that do not belong.
    '{ ping: 1, writeConcern: { w: 1 } }',
    '{ listCollections: 1, $db: "admin" }',
    '{ collStats: "users", scale: "big" }',
    '{ collStats: 1 }',
    '{ serverStatus: 1, repl: "on" }',
    '{ getParameter: { allParameters: true, setParameter: 1 } }',
    // Explains of anything that writes, or is not a read.
    '{ explain: { aggregate: "users", pipeline: [{ $out: "copy" }], cursor: {} } }',
    '{ explain: { aggregate: "users", pipeline: [{ $facet: { a: [{ $merge: "x" }] } }], cursor: {} } }',
    '{ explain: { update: "users", updates: [] } }',
    '{ explain: { delete: "users", deletes: [] } }',
    '{ explain: { findAndModify: "users", remove: true } }',
    '{ explain: { find: "users" }, verbosity: "everything" }',
    // Not a command at all.
    '[]',
    '{}',
    '1',
  ])('refuses %s, naming the allowlist and the Shell', (text) => {
    expect(() => command(text)).toThrow(/read-only commands: ping,.*Shell/);
  });

  it('never names a refused command in its message', () => {
    expect(() => command('{ dropDatabase: 1 }')).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('dropDatabase') as string }),
    );
  });

  it('sets maxTimeMS on commands that take one, never above the cap', () => {
    expect(command('{ dbStats: 1 }').command).toEqual({
      dbStats: new Int32(1),
      maxTimeMS: new Int32(30000),
    });
    expect(command('{ dbStats: 1, maxTimeMS: 10 }').command).toEqual({
      dbStats: new Int32(1),
      maxTimeMS: new Int32(10),
    });
    expect(command('{ dbStats: 1, maxTimeMS: 600000 }').command['maxTimeMS']).toEqual(
      new Int32(30000),
    );
    // Commands that do not take it are sent without it.
    expect(command('{ ping: 1 }').command).toEqual({ ping: new Int32(1) });
  });
});
