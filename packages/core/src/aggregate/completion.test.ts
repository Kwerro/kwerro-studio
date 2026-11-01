// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { stageCompletionSpot } from './completion';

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
