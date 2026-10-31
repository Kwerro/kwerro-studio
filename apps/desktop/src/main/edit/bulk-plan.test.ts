// SPDX-License-Identifier: GPL-3.0-or-later

import { Int32 } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { bulkUpdate } from './bulk-plan';

describe('bulkUpdate', () => {
  it('reads update operators', () => {
    expect(bulkUpdate('{ $set: { a: 1 }, $unset: { b: "" } }')).toEqual({
      $set: { a: new Int32(1) },
      $unset: { b: '' },
    });
  });

  it('reads a pipeline', () => {
    expect(bulkUpdate('  [{ $set: { a: "$b" } }, { $unset: "c" }]')).toEqual([
      { $set: { a: '$b' } },
      { $unset: 'c' },
    ]);
  });

  it('refuses a replacement document, which would overwrite every match', () => {
    expect(() => bulkUpdate('{ a: 1 }')).toThrow(/update operators/);
    expect(() => bulkUpdate('{}')).toThrow(/update operators/);
    expect(() => bulkUpdate('{ $set: { a: 1 }, b: 2 }')).toThrow(/update operators/);
  });

  it('refuses malformed pipelines, pointing at the position', () => {
    expect(() => bulkUpdate('[]')).toThrow(/not valid \(line 1, column 1\)/);
    expect(() => bulkUpdate('[{ $set: { a: 1 } }, 2]')).toThrow(/Each stage/);
    expect(() => bulkUpdate('[{ $set: { a: 1 } ]')).toThrow(/line 1, column 19/);
    expect(() => bulkUpdate('{ $set: { a: ')).toThrow(/line 1, column 14/);
  });
});
