// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { Operation } from '@burrowly/shared';
import { indexBuildPhase, indexBuilds } from './index-builds';

const COMMAND =
  '{"createIndexes":"big","indexes":[{"key":{"a":{"$numberInt":"1"}},"name":"a_s"}],"comment":"burrowly-index:7d2e"}';

/** The two operations of one build, as 8.2.6 shows them. */
const waiting: Operation = {
  opid: 14300,
  kind: 'command',
  namespace: 'p.big',
  description: 'conn2',
  active: true,
  runningMs: 1200,
  client: '127.0.0.1:5000',
  users: [],
  mine: true,
  burrowly: true,
  internal: false,
  commandName: 'createIndexes',
  command: COMMAND,
  waitingForLock: false,
  killPending: false,
};
const coordinator: Operation = {
  ...waiting,
  opid: 14336,
  description: 'IndexBuildsCoordinatorMongod-0',
  internal: true,
  runningMs: 1100,
  message: 'Index Build: scanning collection Index Build: scanning collection: 853395/1000000 85%',
  progress: { done: 853_395, total: 1_000_000 },
};
delete (coordinator as Partial<Operation>).client;

describe('indexBuildPhase', () => {
  it('reads the phase, without the repeated prefix and the count', () => {
    expect(indexBuildPhase(coordinator.message ?? '')).toBe('scanning collection');
    expect(indexBuildPhase('Index Build: inserting keys from external sorter into index')).toBe(
      'inserting keys from external sorter into index',
    );
    expect(indexBuildPhase('Index Build: ')).toBeUndefined();
  });
});

describe('indexBuilds', () => {
  it('joins the waiting command and the server’s build into one, with progress and Stop', () => {
    expect(indexBuilds([coordinator, waiting])).toEqual([
      {
        names: ['a_s'],
        requestId: '7d2e',
        phase: 'scanning collection',
        progress: { done: 853_395, total: 1_000_000 },
        runningMs: 1200,
        command: { opid: 14300, kind: 'command', namespace: 'p.big', users: [], mine: true },
      },
    ]);
  });

  it('keeps a build started elsewhere, and one whose client has gone', () => {
    const elsewhere = { ...waiting, command: COMMAND.replace('burrowly-index:7d2e', 'theirs') };
    const [build] = indexBuilds([elsewhere]);
    expect(build).toMatchObject({ names: ['a_s'] });
    expect(build?.requestId).toBeUndefined();
    const [orphan] = indexBuilds([coordinator]);
    expect(orphan?.command).toBeUndefined();
    expect(orphan?.progress).toEqual({ done: 853_395, total: 1_000_000 });
  });

  it('ignores other operations', () => {
    expect(indexBuilds([{ ...waiting, commandName: 'find', command: '{"find":"big"}' }])).toEqual(
      [],
    );
  });
});
