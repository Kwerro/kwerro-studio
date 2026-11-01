// SPDX-License-Identifier: GPL-3.0-or-later

import { completionSpot, type CompletionSpot, type QueryPart } from '../query/completion';

/*
 * Autocomplete inside the body of one pipeline stage. `$match` reads as a
 * filter, `$sort` as a sort and `$project` as a projection; in other
 * stages, keys at the top of the body are field names and keys deeper in
 * are expression operators. In any stage, a string starting with `$` is a
 * field path.
 */

/** Operators of aggregation expressions and accumulators, for autocomplete. */
export const expressionOperators = [
  // Accumulators
  '$sum',
  '$avg',
  '$min',
  '$max',
  '$first',
  '$last',
  '$push',
  '$addToSet',
  '$count',
  '$stdDevPop',
  '$stdDevSamp',
  '$mergeObjects',
  '$top',
  '$bottom',
  '$topN',
  '$bottomN',
  '$firstN',
  '$lastN',
  '$maxN',
  '$minN',
  '$median',
  '$percentile',
  // Arithmetic
  '$add',
  '$subtract',
  '$multiply',
  '$divide',
  '$mod',
  '$abs',
  '$ceil',
  '$floor',
  '$round',
  '$trunc',
  '$sqrt',
  '$pow',
  '$exp',
  '$ln',
  '$log',
  '$log10',
  // Comparison and logic
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$cmp',
  '$and',
  '$or',
  '$not',
  '$cond',
  '$ifNull',
  '$switch',
  // Strings
  '$concat',
  '$substrCP',
  '$toLower',
  '$toUpper',
  '$trim',
  '$ltrim',
  '$rtrim',
  '$split',
  '$strLenCP',
  '$indexOfCP',
  '$regexMatch',
  '$regexFind',
  '$regexFindAll',
  '$replaceOne',
  '$replaceAll',
  // Arrays
  '$size',
  '$arrayElemAt',
  '$filter',
  '$map',
  '$reduce',
  '$in',
  '$slice',
  '$concatArrays',
  '$reverseArray',
  '$range',
  '$isArray',
  '$zip',
  '$sortArray',
  '$indexOfArray',
  '$arrayToObject',
  '$objectToArray',
  // Dates
  '$dateToString',
  '$dateFromString',
  '$dateAdd',
  '$dateSubtract',
  '$dateDiff',
  '$dateTrunc',
  '$year',
  '$month',
  '$dayOfMonth',
  '$dayOfWeek',
  '$hour',
  '$minute',
  '$second',
  '$week',
  // Types
  '$type',
  '$convert',
  '$toString',
  '$toInt',
  '$toLong',
  '$toDouble',
  '$toDecimal',
  '$toDate',
  '$toObjectId',
  '$toBool',
  // Documents and variables
  '$getField',
  '$setField',
  '$unsetField',
  '$literal',
  '$let',
  '$rand',
  '$function',
  '$accumulator',
] as const;

/** Where the cursor is in a stage's body. */
export type StageCompletionSpot =
  | CompletionSpot
  /** Inside a string starting with `$`: a field path, written from `from`. */
  | { at: 'fieldPath'; prefix: string; from: number }
  /** A key inside an expression: an expression operator. */
  | { at: 'expression'; quoted: boolean; prefix: string; from: number };

function partOf(operator: string): QueryPart {
  if (operator === '$sort') return 'sort';
  if (operator === '$project') return 'projection';
  return 'filter';
}

/** The completion spot at `offset` in the body of a stage with this operator. */
export function stageCompletionSpot(
  body: string,
  offset: number,
  operator: string,
): StageCompletionSpot {
  // A body that is only a string, as `$unwind: "$tags"` has.
  const bare = /^(\s*)["']([^"'\n]*)$/.exec(body.slice(0, offset));
  if (bare && /^\$(?!\$)/.test(bare[2] ?? '')) {
    const from = (bare[1]?.length ?? 0) + 2;
    return { at: 'fieldPath', prefix: body.slice(from, offset), from };
  }
  const spot = completionSpot(body, offset, partOf(operator));
  if (spot.at === 'value' && spot.quoted && /^\$(?!\$)/.test(spot.prefix)) {
    return { at: 'fieldPath', prefix: spot.prefix.slice(1), from: spot.from + 1 };
  }
  if (operator === '$match' || operator === '$sort') return spot;
  if (spot.at === 'key' && spot.scope !== 'top') {
    return { at: 'expression', quoted: spot.quoted, prefix: spot.prefix, from: spot.from };
  }
  return spot;
}
