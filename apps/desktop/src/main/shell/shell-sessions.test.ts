// SPDX-License-Identifier: GPL-3.0-or-later

import type { MongoClient, TransactionOptions } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { SHELL_MAX_SESSIONS, ShellSessions } from './shell-sessions';

const ejson = (value: unknown) => JSON.stringify(value);

function fakeClient() {
  const started: Array<{ options: unknown; transactions: TransactionOptions[]; ended: boolean }> =
    [];
  const client = {
    startSession: vi.fn((options: unknown) => {
      const record = { options, transactions: [] as TransactionOptions[], ended: false };
      started.push(record);
      return {
        startTransaction: (transaction: TransactionOptions) =>
          record.transactions.push(transaction),
        commitTransaction: vi.fn(() => Promise.resolve()),
        abortTransaction: vi.fn(() => Promise.resolve()),
        endSession: () => {
          record.ended = true;
          return Promise.resolve();
        },
      };
    }),
  } as unknown as MongoClient;
  return { client, started };
}

describe('ShellSessions', () => {
  it('starts sessions with only the options it knows', () => {
    const { client, started } = fakeClient();
    const sessions = new ShellSessions();
    sessions.start(client, ejson({ causalConsistency: false }));
    expect(started[0]?.options).toEqual({ causalConsistency: false });
    expect(() => sessions.start(client, ejson({ snapshot: true }))).toThrow(
      /does not take the option/,
    );
    expect(() => sessions.start(client, ejson({ causalConsistency: 1 }))).toThrow(/is not valid/);
  });

  it(`holds at most ${SHELL_MAX_SESSIONS} sessions`, () => {
    const { client } = fakeClient();
    const sessions = new ShellSessions();
    for (let index = 0; index < SHELL_MAX_SESSIONS; index += 1) sessions.start(client, '{}');
    expect(() => sessions.start(client, '{}')).toThrow(/at most 8 sessions/);
  });

  it('maps a transaction’s options for the driver, capping the commit wait', async () => {
    const { client, started } = fakeClient();
    const sessions = new ShellSessions();
    const id = sessions.start(client, '{}');
    await sessions.transaction(
      id,
      'start',
      ejson({
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority', j: true, wtimeout: { $numberInt: '500' } },
        maxCommitTimeMS: { $numberInt: '999999' },
      }),
    );
    expect(started[0]?.transactions).toEqual([
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority', journal: true, wtimeoutMS: 500 },
        maxCommitTimeMS: 30_000,
      },
    ]);
    await expect(sessions.transaction(id, 'start', ejson({ autocommit: true }))).rejects.toThrow(
      /does not take the option/,
    );
  });

  it('ends sessions, and refuses one that has ended', async () => {
    const { client, started } = fakeClient();
    const sessions = new ShellSessions();
    const first = sessions.start(client, '{}');
    sessions.start(client, '{}');
    sessions.end(first);
    expect(started.map(({ ended }) => ended)).toEqual([true, false]);
    await expect(sessions.transaction(first, 'commit', '{}')).rejects.toThrow(/session has ended/);
    sessions.closeAll();
    expect(started.map(({ ended }) => ended)).toEqual([true, true]);
    expect(sessions.size).toBe(0);
  });
});
