// SPDX-License-Identifier: GPL-3.0-or-later

import { andThen } from './call';
import { databaseNamed } from './database';
import { giveHelp } from './help';
import { SHELL_TEXT } from './shell-text';

/*
 * `rs` and `sh`: replica set and sharding helpers, built on commands main's
 * command table lists as reads (`replSetGetStatus`, `replSetGetConfig`,
 * `listShards`, `balancerStatus`) and on finds. Helpers that change the
 * deployment (`rs.add`, `sh.shardCollection`, …) are not run: the shell's
 * write list has no deployment commands, so each says so instead.
 */

type Print = (line: string) => void;

const admin = () => databaseNamed('admin');

const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** A helper that would change the deployment: refused, naming itself. */
function deploymentChange(name: string): () => never {
  return () => {
    throw new Error(
      `${name}() changes the deployment, which Burrowly’s shell does not do. Use your deployment’s own tools for it.`,
    );
  };
}

const RS_CHANGES = [
  'initiate',
  'add',
  'addArb',
  'remove',
  'reconfig',
  'reconfigForPSASet',
  'stepDown',
  'freeze',
  'syncFrom',
] as const;

const SH_CHANGES = [
  'enableSharding',
  'shardCollection',
  'reshardCollection',
  'addShard',
  'removeShard',
  'moveChunk',
  'moveRange',
  'splitAt',
  'splitFind',
  'addShardTag',
  'removeShardTag',
  'addShardToZone',
  'removeShardFromZone',
  'addTagRange',
  'removeTagRange',
  'updateZoneKeyRange',
  'removeRangeFromZone',
  'startBalancer',
  'stopBalancer',
  'setBalancerState',
  'enableBalancing',
  'disableBalancing',
  'enableAutoSplit',
  'disableAutoSplit',
] as const;

const seconds = (date: unknown): number | undefined =>
  date instanceof Date ? Math.round(date.getTime() / 1000) : undefined;

export class ReplicaSet {
  readonly #print: Print;

  constructor(print: Print) {
    this.#print = print;
    for (const name of RS_CHANGES) {
      const refuse = deploymentChange(`rs.${name}`);
      giveHelp(refuse, 'rs', name);
      Object.defineProperty(this, name, { value: refuse });
    }
  }

  status(): unknown {
    return admin().adminCommand({ replSetGetStatus: 1 });
  }

  conf(): unknown {
    return andThen(
      admin().adminCommand({ replSetGetConfig: 1 }),
      (reply) => asObject(reply)['config'],
    );
  }

  config(): unknown {
    return this.conf();
  }

  hello(): unknown {
    return admin().hello();
  }

  isMaster(): unknown {
    return this.hello();
  }

  /** The oplog's size and the time it spans, from its first and last entries. */
  printReplicationInfo(): unknown {
    const oplog = databaseNamed('local').getCollection('oplog.rs');
    return andThen(oplog.stats(), (stats) =>
      andThen(oplog.find({}, { wall: 1 }).sort({ $natural: 1 }).limit(1).toArray(), (first) =>
        andThen(oplog.find({}, { wall: 1 }).sort({ $natural: -1 }).limit(1).toArray(), (last) => {
          const { maxSize, size } = asObject(stats);
          const start = asObject(Array.isArray(first) ? first[0] : undefined)['wall'];
          const end = asObject(Array.isArray(last) ? last[0] : undefined)['wall'];
          const megabytes = (bytes: unknown) =>
            `${(Number(bytes ?? 0) / 1024 / 1024).toFixed(2)} MB`;
          this.#print(`configured oplog size: ${megabytes(maxSize)}`);
          this.#print(`used: ${megabytes(size)}`);
          const [from, to] = [seconds(start), seconds(end)];
          if (from !== undefined && to !== undefined) {
            const span = to - from;
            this.#print(`log length start to end: ${span} secs (${(span / 3600).toFixed(2)} hrs)`);
            this.#print(`oplog first event time: ${(start as Date).toISOString()}`);
            this.#print(`oplog last event time: ${(end as Date).toISOString()}`);
          }
          this.#print(`now: ${new Date().toISOString()}`);
        }),
      ),
    );
  }

  /** How far each secondary is behind the primary, from the replica set's status. */
  printSecondaryReplicationInfo(): unknown {
    return andThen(this.status(), (status) => {
      const members = asObject(status)['members'];
      const list = (Array.isArray(members) ? members : []).map(asObject);
      const primary = list.find((member) => member['stateStr'] === 'PRIMARY');
      const primaryTime = seconds(primary?.['optimeDate']);
      for (const member of list.filter((each) => each['stateStr'] === 'SECONDARY')) {
        const synced = member['optimeDate'];
        this.#print(`source: ${String(member['name'])}`);
        this.#print(`syncedTo: ${synced instanceof Date ? synced.toISOString() : 'unknown'}`);
        const behind = primaryTime === undefined ? undefined : primaryTime - (seconds(synced) ?? 0);
        if (behind !== undefined) this.#print(`${behind} secs behind the primary`);
      }
    });
  }

  [SHELL_TEXT](): string {
    return 'rs: replica set helpers. Type rs.help() for the list.';
  }
}

export class Sharding {
  constructor() {
    for (const name of SH_CHANGES) {
      const refuse = deploymentChange(`sh.${name}`);
      giveHelp(refuse, 'sh', name);
      Object.defineProperty(this, name, { value: refuse });
    }
  }

  /** The shards, the balancer, and the databases and collections the config server knows. */
  status(): unknown {
    const config = databaseNamed('config');
    return andThen(admin().adminCommand({ listShards: 1 }), (shards) =>
      andThen(admin().adminCommand({ balancerStatus: 1 }), (balancer) =>
        andThen(config.getCollection('version').findOne(), (version) =>
          andThen(
            config.getCollection('databases').find().sort({ _id: 1 }).toArray(),
            (databases) =>
              andThen(
                config.getCollection('collections').find().sort({ _id: 1 }).toArray(),
                (collections) => ({
                  shardingVersion: version,
                  shards: asObject(shards)['shards'] ?? [],
                  balancer: {
                    mode: asObject(balancer)['mode'],
                    inBalancerRound: asObject(balancer)['inBalancerRound'],
                  },
                  databases,
                  collections,
                }),
              ),
          ),
        ),
      ),
    );
  }

  getBalancerState(): unknown {
    return andThen(
      admin().adminCommand({ balancerStatus: 1 }),
      (reply) => asObject(reply)['mode'] !== 'off',
    );
  }

  isBalancerRunning(): unknown {
    return andThen(
      admin().adminCommand({ balancerStatus: 1 }),
      (reply) => asObject(reply)['inBalancerRound'] === true,
    );
  }

  getShardMap(): unknown {
    return admin().adminCommand({ getShardMap: 1 });
  }

  listShards(): unknown {
    return andThen(
      admin().adminCommand({ listShards: 1 }),
      (reply) => asObject(reply)['shards'] ?? [],
    );
  }

  [SHELL_TEXT](): string {
    return 'sh: sharding helpers. Type sh.help() for the list.';
  }
}
