// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical } from '../ejson/value';
import { maskedCommand, serverStatusSummary, statusRates } from './server-status';

const int = (n: number) => ({ $numberInt: String(n) });
const long = (n: number) => ({ $numberLong: String(n) });
const date = (ms: number) => ({ $date: { $numberLong: String(ms) } });
const read = (value: unknown) => parseCanonical(JSON.stringify(value));

/** The fields Burrowly reads, as an 8.2 replica set member writes them (checked against one). */
function status(options: { uptime: number; at: number; inserts: number; host?: string }) {
  return read({
    host: options.host ?? 'db1:27017',
    version: '8.2.6',
    process: 'mongod',
    uptime: { $numberDouble: String(options.uptime) },
    localTime: date(options.at),
    connections: {
      current: int(12),
      available: int(838848),
      totalCreated: int(40),
      active: int(3),
    },
    mem: { resident: int(210), virtual: int(3400) },
    wiredTiger: {
      cache: {
        'bytes currently in the cache': long(1_048_576),
        'tracked dirty bytes in the cache': long(4096),
        'maximum bytes configured': long(268_435_456),
      },
    },
    globalLock: {
      currentQueue: { total: int(1), readers: int(1), writers: int(0) },
      activeClients: { total: int(2), readers: int(1), writers: int(1) },
    },
    opcounters: {
      insert: long(options.inserts),
      query: long(10),
      update: long(0),
      delete: long(0),
      getmore: long(0),
      command: long(100),
    },
    network: { bytesIn: long(1000), bytesOut: long(5000), numRequests: long(50) },
    asserts: { regular: int(0), warning: int(0), msg: int(0), user: int(2), rollovers: int(0) },
    repl: {
      setName: 'rs0',
      hosts: ['db1:27017', 'db2:27017'],
      primary: 'db1:27017',
      me: 'db1:27017',
      isWritablePrimary: true,
      secondary: false,
    },
  });
}

describe('serverStatusSummary', () => {
  it('reads what the server is, its load and its replica set', () => {
    expect(serverStatusSummary(status({ uptime: 3600, at: 1_000_000, inserts: 5 }))).toEqual({
      host: 'db1:27017',
      version: '8.2.6',
      process: 'mongod',
      uptimeSeconds: 3600,
      localTimeMs: 1_000_000,
      connections: { current: 12, available: 838848, totalCreated: 40, active: 3 },
      memory: { residentMb: 210, virtualMb: 3400 },
      cache: { usedBytes: 1_048_576, dirtyBytes: 4096, maxBytes: 268_435_456 },
      queues: { readers: 1, writers: 0 },
      activeClients: { readers: 1, writers: 1 },
      counters: {
        insert: 5,
        query: 10,
        update: 0,
        delete: 0,
        getmore: 0,
        command: 100,
        bytesIn: 1000,
        bytesOut: 5000,
        requests: 50,
        assertsRegular: 0,
        assertsWarning: 0,
        assertsUser: 2,
      },
      replicaSet: {
        name: 'rs0',
        hosts: ['db1:27017', 'db2:27017'],
        primary: 'db1:27017',
        me: 'db1:27017',
        writablePrimary: true,
        secondary: false,
      },
    });
  });

  it('leaves out what a server does not report, such as mongos', () => {
    const summary = serverStatusSummary(read({ host: 'router:27017', process: 'mongos' }));
    expect(summary).toMatchObject({ host: 'router:27017', process: 'mongos' });
    expect(summary.cache).toBeUndefined();
    expect(summary.replicaSet).toBeUndefined();
    expect(summary.counters.insert).toBeUndefined();
  });
});

describe('statusRates', () => {
  const before = serverStatusSummary(status({ uptime: 100, at: 1_000_000, inserts: 5 }));

  it('gives each counter per second between two polls', () => {
    const after = serverStatusSummary(status({ uptime: 105, at: 1_005_000, inserts: 55 }));
    expect(statusRates(before, after)).toMatchObject({ insert: 10, query: 0, command: 0 });
  });

  it('gives nothing across a restart, another server, or no time', () => {
    expect(
      statusRates(before, serverStatusSummary(status({ uptime: 2, at: 1_005_000, inserts: 1 }))),
    ).toBeUndefined();
    expect(
      statusRates(
        before,
        serverStatusSummary(status({ uptime: 105, at: 1_005_000, inserts: 6, host: 'db2:27017' })),
      ),
    ).toBeUndefined();
    expect(statusRates(before, before)).toBeUndefined();
  });
});

describe('maskedCommand', () => {
  it('keeps the command and its target, and replaces every value by its type', () => {
    expect(
      maskedCommand(
        read({
          find: 'orders',
          filter: { email: 'ann@example.com', total: int(5), tags: ['a', true] },
          limit: int(3),
        }),
      ),
    ).toBe(
      '{ find: "orders", filter: { email: string, total: int32, tags: [string, boolean] }, limit: int32 }',
    );
  });
});
