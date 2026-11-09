// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type Db, type Document } from 'mongodb';
import {
  MAX_COMMAND_TEXT,
  MAX_OPERATIONS,
  type CurrentOpsFilter,
  type CurrentOpsRequest,
  type CurrentOpsResponse,
  type ServerStatusRequest,
  type ServerStatusResponse,
  type Operation,
} from '@burrowly/shared';
import { aggregateRead } from '../aggregate/read-pipeline';
import { numericCode } from '../browse/browse-errors';
import { PRESERVE_TYPES } from '../browse/browse-service';
import type { ReadOperations } from '../browse/read-operations';
import type { Logger } from '../logger';

/*
 * The operations running on a server, for the server tab: `$currentOp` on
 * admin, filtered on the server, each turned into a summary.
 *
 * Passwords. While the server hashes a `createUser` or `updateUser`
 * password, it shows the command, password included, to anyone who may
 * list operations. Burrowly's own such commands never overlap these reads
 * (the password gate); another client's could, so the command of any user
 * command, or of any command holding a `pwd` or `digestPassword` field at
 * any depth, is dropped here, whole, before anything leaves main.
 *
 * Other commands keep their values: finding a slow query needs its filter,
 * and the renderer shows documents anyway. The UI masks them until asked.
 * Nothing of an operation is logged, only how many there were.
 */

/** The server's code for a user who may not see other users' operations. */
const UNAUTHORIZED = 13;
const MAX_TIME_MS = 5_000;
/** serverStatus takes no maxTimeMS; the driver gives up after this. */
const STATUS_TIMEOUT_MS = 10_000;
const MAX_DEPTH = 50;
/** Commands that carry passwords. Their whole command is left out. */
const PASSWORD_COMMANDS = new Set(['createUser', 'updateUser', 'changeUserPassword']);
const PASSWORD_FIELDS = new Set(['pwd', 'digestPassword']);
/** Fields of a command about the session or cluster, not what it does. */
const NOISE_FIELDS = ['lsid', '$clusterTime', '$db', '$readPreference', '$audit', '$client'];

function entriesOf(value: object): [string, unknown][] {
  return value instanceof Map
    ? [...(value as Map<string, unknown>).entries()]
    : Object.entries(value);
}

/** Whether a command, or anything inside it, may hold a password. */
export function holdsPassword(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return true;
  if (Array.isArray(value)) return value.some((item) => holdsPassword(item, depth + 1));
  if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) return false;
  if ('_bsontype' in value) return false;
  return entriesOf(value).some(
    ([key, field], index) =>
      PASSWORD_FIELDS.has(key) ||
      (depth === 0 && index === 0 && PASSWORD_COMMANDS.has(key)) ||
      holdsPassword(field, depth + 1),
  );
}

/** A number the server sent as a number, Int32, Int64 or Double. */
function num(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'bigint') return Number(value);
  if (value && typeof value === 'object' && 'valueOf' in value) {
    const converted = Number(value.valueOf());
    return Number.isFinite(converted) ? converted : undefined;
  }
  return undefined;
}

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value !== '' ? value.slice(0, max) : undefined;

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The filter as a `$match`: values only, never field names, come from the request. */
export function matchOf(filter: CurrentOpsFilter, marker: string): Document {
  const and: Document[] = [{ 'command.comment': { $ne: marker } }];
  if (filter.namespace) {
    and.push(
      filter.namespace.includes('.')
        ? { ns: filter.namespace }
        : { ns: { $regex: `^${escapeRegex(filter.namespace)}\\.` } },
    );
  }
  if (filter.kinds && filter.kinds.length > 0) and.push({ op: { $in: filter.kinds } });
  if (filter.minSeconds) and.push({ secs_running: { $gte: filter.minSeconds } });
  if (filter.indexBuildsOn) {
    const { database, collection } = filter.indexBuildsOn;
    and.push({
      ns: `${database}.${collection}`,
      $or: [{ 'command.createIndexes': { $exists: true } }, { msg: { $regex: '^Index Build' } }],
    });
  }
  return { $and: and };
}

function commentOf(document: Document): string | undefined {
  const command = document['command'] as Document | undefined;
  const cursor = document['cursor'] as Document | undefined;
  const originating = cursor?.['originatingCommand'] as Document | undefined;
  const comment: unknown = command?.['comment'] ?? originating?.['comment'];
  return typeof comment === 'string' ? comment : undefined;
}

/** One `$currentOp` entry as the server tab shows it. */
export function toOperation(document: Document, me: ReadonlySet<string> | null): Operation {
  const opid: unknown = document['opid'];
  const effective = Array.isArray(document['effectiveUsers'])
    ? (document['effectiveUsers'] as Document[])
    : [];
  const users = effective
    .map((entry) => `${String(entry['user'])}@${String(entry['db'])}`)
    .slice(0, 32);
  const client = text(document['client'], 300) ?? text(document['client_s'], 300);
  const appName = text(document['appName'], 300);
  const command = document['command'] as Document | undefined;
  const commandName = command ? entriesOf(command)[0]?.[0] : undefined;
  const operation: Operation = {
    opid: typeof opid === 'string' ? opid.slice(0, 300) : Math.max(0, Math.trunc(num(opid) ?? 0)),
    kind: text(document['op'], 64) ?? 'none',
    active: document['active'] === true,
    users,
    mine: me === null || users.some((user) => me.has(user)),
    burrowly: commentOf(document)?.startsWith('burrowly-') === true || appName === 'Burrowly',
    internal: client === undefined,
    waitingForLock: document['waitingForLock'] === true,
    killPending: document['killPending'] === true,
  };
  const shard = text(document['shard'], 300);
  if (shard) operation.shard = shard;
  const namespace = text(document['ns'], 400);
  if (namespace) operation.namespace = namespace;
  const description = text(document['desc'], 300);
  if (description) operation.description = description;
  const micros = num(document['microsecs_running']);
  const secs = num(document['secs_running']);
  if (micros !== undefined) operation.runningMs = micros / 1000;
  else if (secs !== undefined) operation.runningMs = secs * 1000;
  if (client) operation.client = client;
  if (appName) operation.appName = appName;
  if (commandName) operation.commandName = commandName.slice(0, 200);
  if (command) {
    if (holdsPassword(command) || holdsPassword(document['cursor'])) {
      operation.commandHidden = 'password';
    } else {
      const shown = Object.fromEntries(
        entriesOf(command).filter(([key]) => !NOISE_FIELDS.includes(key)),
      );
      const whole = BSON.EJSON.stringify(shown, { relaxed: false });
      operation.command = whole.slice(0, MAX_COMMAND_TEXT);
      if (whole.length > MAX_COMMAND_TEXT) operation.commandCut = true;
    }
  }
  const planSummary = text(document['planSummary'], 2_000);
  if (planSummary) operation.planSummary = planSummary;
  const message = text(document['msg'], 2_000);
  if (message) operation.message = message;
  const progress = document['progress'] as Document | undefined;
  const done = num(progress?.['done']);
  const total = num(progress?.['total']);
  if (done !== undefined && total !== undefined && done >= 0 && total >= 0) {
    operation.progress = { done, total };
  }
  return operation;
}

export class OpsService {
  constructor(private readonly options: { operations: ReadOperations; logger: Logger }) {}

  /**
   * serverStatus of the server the connection reaches, every section the
   * server gives by default, without the cluster's time fields. Shown, never
   * logged; the renderer summarises it.
   */
  serverStatus({ requestId, connectionId }: ServerStatusRequest): Promise<ServerStatusResponse> {
    return this.options.operations.run(
      'server_status',
      connectionId,
      async (client, signal) => {
        const reply = await client
          .db('admin')
          .command(
            { serverStatus: 1 },
            { ...PRESERVE_TYPES, signal, timeoutMS: STATUS_TIMEOUT_MS },
          );
        const copy = { ...reply };
        delete copy['$clusterTime'];
        delete copy['operationTime'];
        return {
          status: BSON.EJSON.stringify(copy, { relaxed: false }),
          at: new Date().toISOString(),
        };
      },
      requestId,
    );
  }

  /** Operations running now, as the filter selects them; cancel through `browse:cancel`. */
  current({ requestId, connectionId, filter }: CurrentOpsRequest): Promise<CurrentOpsResponse> {
    const { operations, logger } = this.options;
    return operations.run(
      'current_ops',
      connectionId,
      async (client, signal) => {
        const admin = client.db('admin');
        // Its own read carries this comment, so it is left out of what it lists.
        const marker = `burrowly-ops:${requestId}`;
        const idle = filter.idle === true;
        const read = (allUsers: boolean) =>
          operations.passwordGate.readingOperations(async () => {
            const cursor = aggregateRead(
              admin,
              [
                { $currentOp: { allUsers, idleConnections: idle, idleSessions: idle } },
                { $match: matchOf(filter, marker) },
                { $limit: MAX_OPERATIONS + 1 },
              ],
              { ...PRESERVE_TYPES, maxTimeMS: MAX_TIME_MS, comment: marker, signal },
            );
            try {
              return (await cursor.toArray()) as Document[];
            } finally {
              await cursor.close().catch(() => undefined);
            }
          });
        let scope: CurrentOpsResponse['scope'] = filter.mine ? 'own' : 'all';
        let found: Document[];
        try {
          found = await read(!filter.mine);
        } catch (error: unknown) {
          if (filter.mine || numericCode(error) !== UNAUTHORIZED) throw error;
          // Without the right to see others' operations, a user sees their own.
          scope = 'own';
          found = await read(false);
        }
        const me = scope === 'own' ? null : await signedIn(admin, signal);
        const list = found.slice(0, MAX_OPERATIONS).map((entry) => {
          const operation = toOperation(entry, me);
          return scope === 'own' ? { ...operation, mine: true } : operation;
        });
        logger.debug('ops.current', { count: list.length, scope });
        return {
          operations: list,
          scope,
          truncated: found.length > MAX_OPERATIONS,
          at: new Date().toISOString(),
        };
      },
      requestId,
    );
  }
}

/** The users this connection is signed in as, `user@db`; null when the server has none. */
async function signedIn(admin: Db, signal: AbortSignal): Promise<Set<string> | null> {
  const status = await admin.command({ connectionStatus: 1 }, { signal });
  const info = status['authInfo'] as Document | undefined;
  const users = Array.isArray(info?.['authenticatedUsers'])
    ? (info['authenticatedUsers'] as Document[])
    : [];
  if (users.length === 0) return null;
  return new Set(users.map((user) => `${String(user['user'])}@${String(user['db'])}`));
}
