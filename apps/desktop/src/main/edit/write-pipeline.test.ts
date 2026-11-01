// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { writePipeline } from './write-pipeline';

describe('writePipeline', () => {
  it('finds where $out and $merge write', () => {
    expect(writePipeline('[ { $match: {} }, { $out: "copy" } ]', 'shop')).toMatchObject({
      operator: '$out',
      target: { database: 'shop', collection: 'copy' },
      before: [{ $match: {} }],
    });
    expect(writePipeline('[ { $out: { db: "reports", coll: "copy" } } ]', 'shop').target).toEqual({
      database: 'reports',
      collection: 'copy',
    });
    expect(
      writePipeline('[ { $merge: { into: { db: "r", coll: "c" }, on: "_id" } } ]', 'shop'),
    ).toMatchObject({ operator: '$merge', target: { database: 'r', collection: 'c' } });
    expect(writePipeline('[ { $merge: "c" } ]', 'shop').target).toEqual({
      database: 'shop',
      collection: 'c',
    });
  });

  it('leaves out stages that are commented out', () => {
    const pipeline = writePipeline('[\n  // { $limit: 1 },\n  { $out: "copy" },\n]', 'shop');
    expect(pipeline.stages).toHaveLength(1);
  });

  it('refuses a pipeline that does not write, or writes anywhere but last', () => {
    const refused = (text: string) => () => writePipeline(text, 'shop');
    expect(refused('[ { $match: {} } ]')).toThrow('does not write');
    expect(refused('[ { $out: "a" }, { $match: {} } ]')).toThrow('must be the last stage');
    expect(refused('[ { $facet: { a: [ { $out: "x" } ] } }, { $out: "b" } ]')).toThrow(
      'Only the last stage may write',
    );
    expect(refused('[ { $out: { db: "r" } } ]')).toThrow('Name the collection');
    expect(refused('[ { $out: "" } ]')).toThrow('Name the collection');
    expect(refused('[ { $out: ')).toThrow('not valid (line 1');
  });
});
