// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonValue } from '../ejson/value';
import { fieldOf } from '../ejson/value';

/*
 * A readable summary of `serverStatus`: what the server is, its connections,
 * memory and cache, queues, and its counters, which two polls turn into
 * rates. Sections a server does not report (mongos has no WiredTiger cache,
 * a standalone no replica set) are left out; the raw reply has everything.
 */

export interface ServerStatusSummary {
  host?: string;
  version?: string;
  /** `mongod` or `mongos`. */
  process?: string;
  uptimeSeconds?: number;
  /** When this reply was written, by the server's clock, in milliseconds. */
  localTimeMs?: number;
  connections?: { current?: number; available?: number; totalCreated?: number; active?: number };
  memory?: { residentMb?: number; virtualMb?: number };
  cache?: { usedBytes?: number; dirtyBytes?: number; maxBytes?: number };
  queues?: { readers?: number; writers?: number };
  activeClients?: { readers?: number; writers?: number };
  /** Running totals since the server started; see `statusRates`. */
  counters: Record<StatusCounter, number | undefined>;
  replicaSet?: {
    name?: string;
    primary?: string;
    me?: string;
    writablePrimary?: boolean;
    secondary?: boolean;
    hosts: string[];
  };
}

export const statusCounters = [
  'insert',
  'query',
  'update',
  'delete',
  'getmore',
  'command',
  'bytesIn',
  'bytesOut',
  'requests',
  'assertsRegular',
  'assertsWarning',
  'assertsUser',
] as const;
export type StatusCounter = (typeof statusCounters)[number];

function at(value: BsonValue | undefined, path: string): BsonValue | undefined {
  let current = value;
  for (const part of path.split('.')) {
    if (!current) return undefined;
    current = fieldOf(current, part);
  }
  return current;
}

function number(value: BsonValue | undefined): number | undefined {
  if (!value) return undefined;
  if (
    value.type === 'int32' ||
    value.type === 'int64' ||
    value.type === 'double' ||
    value.type === 'decimal128'
  ) {
    const parsed = Number(value.value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (value.type === 'date') {
    const parsed = Number(value.ms);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

const text = (value: BsonValue | undefined): string | undefined =>
  value?.type === 'string' ? value.value : undefined;

const boolean = (value: BsonValue | undefined): boolean | undefined =>
  value?.type === 'boolean' ? value.value : undefined;

/** Fields that are undefined are left out, so a section of nothing can be dropped. */
function defined<T extends object>(value: T): T | undefined {
  const kept = Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined));
  return Object.keys(kept).length > 0 ? (kept as T) : undefined;
}

const COUNTER_PATHS: Record<StatusCounter, string> = {
  insert: 'opcounters.insert',
  query: 'opcounters.query',
  update: 'opcounters.update',
  delete: 'opcounters.delete',
  getmore: 'opcounters.getmore',
  command: 'opcounters.command',
  bytesIn: 'network.bytesIn',
  bytesOut: 'network.bytesOut',
  requests: 'network.numRequests',
  assertsRegular: 'asserts.regular',
  assertsWarning: 'asserts.warning',
  assertsUser: 'asserts.user',
};

export function serverStatusSummary(status: BsonValue): ServerStatusSummary {
  const summary: ServerStatusSummary = {
    counters: Object.fromEntries(
      statusCounters.map((counter) => [counter, number(at(status, COUNTER_PATHS[counter]))]),
    ) as ServerStatusSummary['counters'],
  };
  const host = text(fieldOf(status, 'host'));
  if (host) summary.host = host;
  const version = text(fieldOf(status, 'version'));
  if (version) summary.version = version;
  const process = text(fieldOf(status, 'process'));
  if (process) summary.process = process;
  const uptime = number(fieldOf(status, 'uptime'));
  if (uptime !== undefined) summary.uptimeSeconds = uptime;
  const localTime = number(fieldOf(status, 'localTime'));
  if (localTime !== undefined) summary.localTimeMs = localTime;
  const connections = defined({
    current: number(at(status, 'connections.current')),
    available: number(at(status, 'connections.available')),
    totalCreated: number(at(status, 'connections.totalCreated')),
    active: number(at(status, 'connections.active')),
  });
  if (connections) summary.connections = connections;
  const memory = defined({
    residentMb: number(at(status, 'mem.resident')),
    virtualMb: number(at(status, 'mem.virtual')),
  });
  if (memory) summary.memory = memory;
  const cache = at(status, 'wiredTiger.cache');
  const cached = defined({
    usedBytes: number(cache && fieldOf(cache, 'bytes currently in the cache')),
    dirtyBytes: number(cache && fieldOf(cache, 'tracked dirty bytes in the cache')),
    maxBytes: number(cache && fieldOf(cache, 'maximum bytes configured')),
  });
  if (cached) summary.cache = cached;
  const queues = defined({
    readers: number(at(status, 'globalLock.currentQueue.readers')),
    writers: number(at(status, 'globalLock.currentQueue.writers')),
  });
  if (queues) summary.queues = queues;
  const active = defined({
    readers: number(at(status, 'globalLock.activeClients.readers')),
    writers: number(at(status, 'globalLock.activeClients.writers')),
  });
  if (active) summary.activeClients = active;
  const repl = fieldOf(status, 'repl');
  if (repl?.type === 'document') {
    const hosts = fieldOf(repl, 'hosts');
    const set = {
      hosts:
        hosts?.type === 'array'
          ? hosts.items.flatMap((item) => (item.type === 'string' ? [item.value] : []))
          : [],
    } as NonNullable<ServerStatusSummary['replicaSet']>;
    const name = text(fieldOf(repl, 'setName'));
    if (name) set.name = name;
    const primary = text(fieldOf(repl, 'primary'));
    if (primary) set.primary = primary;
    const me = text(fieldOf(repl, 'me'));
    if (me) set.me = me;
    const writable =
      boolean(fieldOf(repl, 'isWritablePrimary')) ?? boolean(fieldOf(repl, 'ismaster'));
    if (writable !== undefined) set.writablePrimary = writable;
    const secondary = boolean(fieldOf(repl, 'secondary'));
    if (secondary !== undefined) set.secondary = secondary;
    summary.replicaSet = set;
  }
  return summary;
}

/**
 * Each counter's rate per second between two polls of the same server.
 * Undefined when they cannot be compared: another server answered, or it
 * restarted (its uptime went back), or no time passed.
 */
export function statusRates(
  before: ServerStatusSummary,
  after: ServerStatusSummary,
): Partial<Record<StatusCounter, number>> | undefined {
  if (before.host !== after.host) return undefined;
  if (
    before.uptimeSeconds !== undefined &&
    after.uptimeSeconds !== undefined &&
    after.uptimeSeconds < before.uptimeSeconds
  ) {
    return undefined;
  }
  const elapsed =
    before.localTimeMs !== undefined && after.localTimeMs !== undefined
      ? (after.localTimeMs - before.localTimeMs) / 1000
      : undefined;
  if (elapsed === undefined || elapsed <= 0) return undefined;
  const rates: Partial<Record<StatusCounter, number>> = {};
  for (const counter of statusCounters) {
    const a = before.counters[counter];
    const b = after.counters[counter];
    if (a === undefined || b === undefined || b < a) continue;
    rates[counter] = (b - a) / elapsed;
  }
  return rates;
}

/**
 * A command on one line with its values replaced by their types, so the
 * operations list can show what a command does without what it holds:
 * `{ find: "orders", filter: { email: string, total: int32 } }`. The first
 * field's value (the command's target) stays.
 */
export function maskedCommand(command: BsonValue): string {
  const mask = (value: BsonValue, depth: number): string => {
    if (depth > 20) return '…';
    switch (value.type) {
      case 'document':
        return `{ ${value.fields.map(([key, field]) => `${key}: ${mask(field, depth + 1)}`).join(', ')} }`;
      case 'array':
        return `[${value.items.map((item) => mask(item, depth + 1)).join(', ')}]`;
      default:
        return value.type;
    }
  };
  if (command.type !== 'document') return mask(command, 0);
  return `{ ${command.fields
    .map(([key, field], index) =>
      index === 0 && (field.type === 'string' || field.type === 'int32' || field.type === 'double')
        ? `${key}: ${field.type === 'string' ? JSON.stringify(field.value) : field.value}`
        : `${key}: ${mask(field, 1)}`,
    )
    .join(', ')} }`;
}
