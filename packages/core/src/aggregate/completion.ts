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

/** Where the cursor is in the text of a whole pipeline. */
export type PipelineCompletionSpot =
  /** The key of a stage: a stage operator. */
  | { at: 'stageOperator'; quoted: boolean; prefix: string; from: number }
  /** In the body of the stage at `stage` (counting the stages that are not commented out). */
  | { at: 'inStage'; stage: number; operator: string; spot: StageCompletionSpot }
  | { at: 'none' };

/**
 * The completion spot at `offset` in a pipeline's text, `[ { $match: … }, … ]`:
 * a stage operator where a stage's key goes, or what its body completes.
 * Like `completionSpot`, it reads the text before the cursor, valid or not.
 */
export function pipelineCompletionSpot(text: string, offset: number): PipelineCompletionSpot {
  const none = { at: 'none' } as const;
  const brackets: string[] = [];
  let stage = -1;
  let operator: string | undefined;
  /** Where the body of the current stage starts, after its colon. */
  let bodyStart = -1;
  let previous = '';
  // Inside a stage, before its colon: where the operator goes.
  const atOperator = () => brackets.length === 2 && bodyStart === -1 && operator === undefined;

  let i = 0;
  while (i < offset) {
    const char = text.charAt(i);
    if (/\s/.test(char)) {
      i += 1;
      continue;
    }
    if (char === '/' && text.charAt(i + 1) === '/') {
      const end = text.indexOf('\n', i);
      if (end === -1 || end >= offset) return none;
      i = end + 1;
      continue;
    }
    if (char === '/' && text.charAt(i + 1) === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1 || end + 2 > offset) return none;
      i = end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      let j = i + 1;
      while (j < text.length && text.charAt(j) !== char && text.charAt(j) !== '\n') {
        j += text.charAt(j) === '\\' ? 2 : 1;
      }
      if (j >= offset) {
        if (atOperator()) {
          return {
            at: 'stageOperator',
            quoted: true,
            prefix: text.slice(i + 1, offset),
            from: i + 1,
          };
        }
        break;
      }
      if (atOperator()) operator = text.slice(i + 1, j);
      previous = char;
      i = j + 1;
      continue;
    }
    if (char === '/' && brackets.length > 2 && /^[:,[(]$/.test(previous)) {
      // A regex literal: skip it, so brackets inside do not count.
      let j = i + 1;
      let inClass = false;
      while (j < text.length && text.charAt(j) !== '\n') {
        const c = text.charAt(j);
        if (c === '\\') j += 1;
        else if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
        j += 1;
      }
      if (j >= offset) return none;
      i = j + 1;
      previous = '/';
      continue;
    }
    if (/[\w$]/.test(char)) {
      let j = i + 1;
      while (j < text.length && /[\w$.]/.test(text.charAt(j))) j += 1;
      if (j >= offset) {
        if (atOperator()) {
          return { at: 'stageOperator', quoted: false, prefix: text.slice(i, offset), from: i };
        }
        break;
      }
      if (atOperator()) operator = text.slice(i, j);
      previous = text.charAt(j - 1);
      i = j;
      continue;
    }
    switch (char) {
      case '[':
      case '{':
      case '(':
        if (brackets.length === 0 && char !== '[') return none;
        brackets.push(char);
        if (brackets.length === 2 && char === '{') {
          stage += 1;
          operator = undefined;
          bodyStart = -1;
        }
        break;
      case ']':
      case '}':
      case ')':
        brackets.pop();
        if (brackets.length < 2) bodyStart = -1;
        break;
      case ':':
        if (brackets.length === 2 && bodyStart === -1) bodyStart = i + 1;
        break;
    }
    previous = char;
    i += 1;
  }
  if (brackets.length < 2 || brackets[1] !== '{') return none;
  if (bodyStart === -1) {
    return atOperator() ? { at: 'stageOperator', quoted: false, prefix: '', from: offset } : none;
  }
  const spot = stageCompletionSpot(text.slice(bodyStart), offset - bodyStart, operator ?? '');
  return {
    at: 'inStage',
    stage,
    operator: operator ?? '',
    spot: spot.at === 'none' ? spot : { ...spot, from: spot.from + bodyStart },
  };
}
