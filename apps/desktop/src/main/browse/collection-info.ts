// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type Document } from 'mongodb';
import {
  validationActions,
  validationLevels,
  type CollectionOptionsResponse,
  type CollectionStatsResponse,
  type IndexInfo,
  type StorageStats,
} from '@burrowly/shared';

/*
 * Turns server answers ($collStats, listIndexes, $indexStats,
 * listCollections) into the IPC shapes. Pure, so they are tested without a
 * server; anything unexpected becomes a neutral default, never a crash.
 */

const ejson = (value: unknown): string => BSON.EJSON.stringify(value, { relaxed: false });

/** Sizes arrive as numbers, or as Int32, Int64 or Double when not promoted. */
function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  if (value && typeof value === 'object') {
    // Long has toNumber(); Int32 and Double convert through valueOf().
    const converted =
      'toNumber' in value ? (value as { toNumber(): number }).toNumber() : Number(value);
    return Number.isFinite(converted) ? converted : undefined;
  }
  return undefined;
}

function storageStats(raw: Document): StorageStats {
  const count = num(raw['count']) ?? 0;
  const size = num(raw['size']) ?? 0;
  const storageSize = num(raw['storageSize']) ?? 0;
  const totalIndexSize = num(raw['totalIndexSize']) ?? 0;
  const indexSizes: Record<string, number> = {};
  const rawSizes = raw['indexSizes'] as Document | undefined;
  for (const [name, value] of Object.entries(rawSizes ?? {})) {
    const bytes = num(value);
    if (bytes !== undefined) indexSizes[name] = bytes;
  }
  const stats: StorageStats = {
    count,
    size,
    avgObjSize: num(raw['avgObjSize']) ?? (count > 0 ? size / count : 0),
    storageSize,
    totalIndexSize,
    totalSize: num(raw['totalSize']) ?? storageSize + totalIndexSize,
    nindexes: num(raw['nindexes']) ?? Object.keys(indexSizes).length,
    indexSizes,
    capped: raw['capped'] === true,
  };
  const free = num(raw['freeStorageSize']);
  if (free !== undefined) stats.freeStorageSize = free;
  if (stats.capped) {
    const max = num(raw['max']);
    const maxSize = num(raw['maxSize']);
    if (max !== undefined && max > 0) stats.max = max;
    if (maxSize !== undefined) stats.maxSize = maxSize;
  }
  return stats;
}

function sum(all: StorageStats[]): StorageStats {
  const total = (pick: (s: StorageStats) => number | undefined) =>
    all.reduce((acc, s) => acc + (pick(s) ?? 0), 0);
  const indexSizes: Record<string, number> = {};
  for (const stats of all) {
    for (const [name, bytes] of Object.entries(stats.indexSizes)) {
      indexSizes[name] = (indexSizes[name] ?? 0) + bytes;
    }
  }
  const count = total((s) => s.count);
  const size = total((s) => s.size);
  const combined: StorageStats = {
    count,
    size,
    avgObjSize: count > 0 ? size / count : 0,
    storageSize: total((s) => s.storageSize),
    totalIndexSize: total((s) => s.totalIndexSize),
    totalSize: total((s) => s.totalSize),
    nindexes: Math.max(0, ...all.map((s) => s.nindexes)),
    indexSizes,
    capped: all.some((s) => s.capped),
  };
  if (all.some((s) => s.freeStorageSize !== undefined)) {
    combined.freeStorageSize = total((s) => s.freeStorageSize);
  }
  return combined;
}

/** `$collStats` returns one document per shard of a sharded collection, else one. */
export function toCollectionStats(results: Document[]): CollectionStatsResponse {
  const perShard = results.map((result) => ({
    shard: typeof result['shard'] === 'string' ? result['shard'] : '',
    stats: storageStats((result['storageStats'] as Document | undefined) ?? {}),
  }));
  const [only] = perShard;
  if (perShard.length === 1 && only) return { stats: only.stats, shards: [] };
  return { stats: sum(perShard.map((s) => s.stats)), shards: perShard };
}

/** Index options shown on their own; the rest are listed as "other options". */
const KNOWN_INDEX_FIELDS = new Set([
  'v',
  'key',
  'name',
  'ns',
  'unique',
  'sparse',
  'hidden',
  'expireAfterSeconds',
  'partialFilterExpression',
]);

export interface IndexUsage {
  ops: number;
  since: Date;
}

/** `$indexStats` returns one document per index and shard; usage adds up across shards. */
export function toIndexUsage(results: Document[]): Map<string, IndexUsage> {
  const usage = new Map<string, IndexUsage>();
  for (const result of results) {
    const name: unknown = result['name'];
    const accesses = result['accesses'] as Document | undefined;
    const ops = num(accesses?.['ops']);
    const since: unknown = accesses?.['since'];
    if (typeof name !== 'string' || ops === undefined || !(since instanceof Date)) continue;
    const known = usage.get(name);
    usage.set(name, {
      ops: (known?.ops ?? 0) + ops,
      since: known && known.since < since ? known.since : since,
    });
  }
  return usage;
}

export function toIndexInfo(spec: Document, usage: IndexUsage | undefined): IndexInfo {
  const key = Object.entries((spec['key'] as Document | undefined) ?? {}).map(
    ([field, kind]): [string, string] => [field, String(num(kind) ?? kind)],
  );
  const info: IndexInfo = {
    name: typeof spec['name'] === 'string' ? spec['name'] : '',
    key,
    unique: spec['unique'] === true,
    sparse: spec['sparse'] === true,
    hidden: spec['hidden'] === true,
  };
  const ttl = num(spec['expireAfterSeconds']);
  if (ttl !== undefined) info.expireAfterSeconds = ttl;
  if (spec['partialFilterExpression'] !== undefined) {
    info.partialFilterExpression = ejson(spec['partialFilterExpression']);
  }
  const other = Object.fromEntries(
    Object.entries(spec).filter(([field]) => !KNOWN_INDEX_FIELDS.has(field)),
  );
  if (Object.keys(other).length > 0) info.otherOptions = ejson(other);
  if (usage) info.usage = { ops: usage.ops, since: usage.since.toISOString() };
  return info;
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return values.find((candidate) => candidate === value);
}

const SEPARATE_OPTIONS = new Set([
  'validator',
  'validationLevel',
  'validationAction',
  'viewOn',
  'pipeline',
]);

/** One `listCollections` entry (with `nameOnly: false`). */
export function toCollectionOptions(entry: Document): CollectionOptionsResponse {
  const options = (entry['options'] as Document | undefined) ?? {};
  const kind: unknown = entry['type'];
  const type = kind === 'view' || kind === 'timeseries' ? kind : 'collection';
  // Validation and view definitions have their own fields; `options` holds the rest.
  const rest = Object.fromEntries(
    Object.entries(options).filter(([key]) => !SEPARATE_OPTIONS.has(key)),
  );
  const result: CollectionOptionsResponse = { type, options: ejson(rest) };
  if (options['validator'] !== undefined) result.validator = ejson(options['validator']);
  const level = oneOf(validationLevels, options['validationLevel']);
  if (level) result.validationLevel = level;
  const action = oneOf(validationActions, options['validationAction']);
  if (action) result.validationAction = action;
  if (typeof options['viewOn'] === 'string') result.viewOn = options['viewOn'];
  if (options['pipeline'] !== undefined) result.pipeline = ejson(options['pipeline']);
  return result;
}
