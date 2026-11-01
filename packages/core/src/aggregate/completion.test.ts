// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { pipelineCompletionSpot, stageCompletionSpot } from './completion';

/** The spot at the `|` in a stage body. */
function spot(textWithCursor: string, operator: string) {
  return stageCompletionSpot(
    textWithCursor.replace('|', ''),
    textWithCursor.indexOf('|'),
    operator,
  );
}

describe('stageCompletionSpot', () => {
  it('completes field paths in strings starting with $', () => {
    expect(spot('{ _id: "$na|" }', '$group')).toEqual({ at: 'fieldPath', prefix: 'na', from: 9 });
    expect(spot('"$|"', '$unwind')).toEqual({ at: 'fieldPath', prefix: '', from: 2 });
    expect(spot('{ $expr: { $gt: ["$qty|", 1] } }', '$match')).toMatchObject({
      at: 'fieldPath',
      prefix: 'qty',
    });
  });

  it('leaves variables and ordinary strings alone', () => {
    expect(spot('{ a: "$$RO|" }', '$set')).toMatchObject({ at: 'value', quoted: true });
    expect(spot('{ a: "ab|" }', '$set')).toMatchObject({ at: 'value', prefix: 'ab' });
  });

  it('reads $match as a filter and $sort as a sort', () => {
    expect(spot('{ |', '$match')).toMatchObject({ at: 'key', part: 'filter', scope: 'top' });
    expect(spot('{ age: { $g| } }', '$match')).toMatchObject({ at: 'key', scope: 'operators' });
    expect(spot('{ age: |', '$sort')).toMatchObject({ at: 'value', part: 'sort' });
  });

  it('offers field names at the top of other stages and operators inside expressions', () => {
    expect(spot('{ |', '$group')).toMatchObject({ at: 'key', scope: 'top' });
    expect(spot('{ total: { $s| } }', '$group')).toEqual({
      at: 'expression',
      quoted: false,
      prefix: '$s',
      from: 11,
    });
    expect(spot('{ name: { $concat: ["a", { $to| }] } }', '$project')).toMatchObject({
      at: 'expression',
    });
  });
});

describe('pipelineCompletionSpot', () => {
  const at = (textWithCursor: string) =>
    pipelineCompletionSpot(textWithCursor.replace('|', ''), textWithCursor.indexOf('|'));

  it('offers stage operators where a stage starts', () => {
    expect(at('[ { $gr|')).toEqual({ at: 'stageOperator', quoted: false, prefix: '$gr', from: 4 });
    expect(at('[\n  { $match: {} },\n  { |')).toEqual({
      at: 'stageOperator',
      quoted: false,
      prefix: '',
      from: 24,
    });
    expect(at('[ { "$li|')).toMatchObject({ at: 'stageOperator', quoted: true, prefix: '$li' });
  });

  it('completes in the body of the stage at the cursor', () => {
    const text = '[ { $match: { a: 1 } }, { $group: { _id: "$na|" } } ]';
    expect(at(text)).toEqual({
      at: 'inStage',
      stage: 1,
      operator: '$group',
      spot: { at: 'fieldPath', prefix: 'na', from: text.indexOf('$na') + 1 },
    });
    expect(at('[ { $match: { age: { $g| } } } ]')).toMatchObject({
      at: 'inStage',
      stage: 0,
      spot: { at: 'key', scope: 'operators', prefix: '$g' },
    });
  });

  it('does not count stages that are commented out', () => {
    expect(at('[\n  // { $limit: 1 },\n  { $sort: { | } }\n]')).toMatchObject({
      at: 'inStage',
      stage: 0,
      operator: '$sort',
      spot: { at: 'key', part: 'sort' },
    });
  });

  it('skips brackets in strings and regular expressions', () => {
    expect(at('[ { $match: { a: "{[", b: /[{]/ } }, { $set: { x: { $to| } } } ]')).toMatchObject({
      at: 'inStage',
      stage: 1,
      spot: { at: 'expression', prefix: '$to' },
    });
  });

  it('offers nothing outside stages or in comments', () => {
    expect(at('[ |')).toEqual({ at: 'none' });
    expect(at('{ |')).toEqual({ at: 'none' });
    expect(at('[ // { $ma|')).toEqual({ at: 'none' });
    expect(at('[ { $match: {} } |')).toEqual({ at: 'none' });
  });
});
