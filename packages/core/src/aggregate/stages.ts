// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonDocument, BsonValue } from '../ejson/value';

/**
 * Stage operators of a collection's aggregation, for the operator picker
 * and autocomplete. The list only helps: any `$name` may be written, and
 * the server says whether its version knows it.
 */
export const stageOperators = [
  '$addFields',
  '$bucket',
  '$bucketAuto',
  '$changeStream',
  '$collStats',
  '$count',
  '$densify',
  '$facet',
  '$fill',
  '$geoNear',
  '$graphLookup',
  '$group',
  '$indexStats',
  '$limit',
  '$lookup',
  '$match',
  '$merge',
  '$out',
  '$planCacheStats',
  '$project',
  '$redact',
  '$replaceRoot',
  '$replaceWith',
  '$sample',
  '$search',
  '$searchMeta',
  '$set',
  '$setWindowFields',
  '$skip',
  '$sort',
  '$sortByCount',
  '$unionWith',
  '$unset',
  '$unwind',
  '$vectorSearch',
] as const;

/** Stages the server accepts only as the first of a pipeline. */
export const FIRST_STAGES: ReadonlySet<string> = new Set([
  '$changeStream',
  '$collStats',
  '$currentOp',
  '$documents',
  '$geoNear',
  '$indexStats',
  '$listLocalSessions',
  '$listSampledQueries',
  '$listSearchIndexes',
  '$listSessions',
  '$planCacheStats',
  '$querySettings',
  '$search',
  '$searchMeta',
  '$shardedDataDistribution',
  '$vectorSearch',
]);

/** Stages that write their input to a collection. */
export const WRITE_STAGES: ReadonlySet<string> = new Set(['$out', '$merge']);

/** The operator of a stage document such as `{ $match: … }`. */
export function stageOperator(stage: BsonDocument): string | undefined {
  return stage.fields[0]?.[0];
}

/** Where a pipeline writes: the collection its `$out` or `$merge` names. */
export interface WriteTarget {
  operator: '$out' | '$merge';
  /** The stage's place among the pipeline's stages. */
  index: number;
  /** Another database than the pipeline's own, when the stage names one. */
  database?: string;
  /** Undefined when the stage does not name it in a form we can read. */
  collection?: string;
}

const textOf = (value: BsonValue | undefined): string | undefined =>
  value?.type === 'string' ? value.value : undefined;

function field(value: BsonValue | undefined, name: string): BsonValue | undefined {
  return value?.type === 'document' ? value.fields.find(([key]) => key === name)?.[1] : undefined;
}

/** `"coll"` or `{ db: "…", coll: "…" }`, as `$out` and `$merge`'s `into` take them. */
function namespaceOf(value: BsonValue | undefined): Pick<WriteTarget, 'database' | 'collection'> {
  const name = textOf(value);
  if (name !== undefined) return { collection: name };
  const database = textOf(field(value, 'db'));
  const collection = textOf(field(value, 'coll'));
  return {
    ...(database !== undefined && { database }),
    ...(collection !== undefined && { collection }),
  };
}

/**
 * The stage of a pipeline that writes, and where to. The server allows it
 * only last, but it is found wherever it is, so nothing that writes passes
 * for a read.
 */
export function writeTarget(stages: BsonDocument[]): WriteTarget | undefined {
  for (const [index, stage] of stages.entries()) {
    const [operator, body] = stage.fields[0] ?? [];
    if (operator === '$out') return { operator, index, ...namespaceOf(body) };
    if (operator === '$merge') {
      return { operator, index, ...namespaceOf(textOf(body) ? body : field(body, 'into')) };
    }
  }
  return undefined;
}

/**
 * Whether a write stage appears anywhere in the value, also inside
 * `$facet`, `$lookup` or `$unionWith`. The server refuses those there, but
 * a read refuses them before asking it.
 */
export function mentionsWriteStage(value: BsonValue): boolean {
  if (value.type === 'array') return value.items.some(mentionsWriteStage);
  if (value.type !== 'document') return false;
  return value.fields.some(([key, item]) => WRITE_STAGES.has(key) || mentionsWriteStage(item));
}
