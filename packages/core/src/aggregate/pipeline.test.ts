// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseQueryPipeline, parseQueryValue } from '../query/parse';
import type { BsonDocument } from '../ejson/value';
import {
  enabledPipelineText,
  parsePipeline,
  pipelineText,
  stageText,
  type PipelineStage,
} from './pipeline';
import { mentionsWriteStage, writeTarget } from './stages';
import { pipelineFields, stageOutputFields } from './fields';

function stages(text: string) {
  const result = parsePipeline(text);
  if (!result.ok) throw new Error(`${result.error.code} at ${result.error.offset}`);
  return result.value;
}

function failure(text: string) {
  const result = parsePipeline(text);
  if (result.ok) throw new Error('expected a syntax error');
  return result.error;
}

const bare = (list: { operator: string; body: string; enabled: boolean }[]) =>
  list.map(({ operator, body, enabled }) => ({ operator, body, enabled }));

function documents(text: string): BsonDocument[] {
  return stages(text).stages.map((stage) => stage.document);
}

describe('parseQueryPipeline', () => {
  it('reads stages and where each sits', () => {
    const text = '[ { $match: { a: 1 } }, { $limit: 5 } ]';
    const result = parseQueryPipeline(text);
    if (!result.ok) throw new Error('should parse');
    const [match, limit] = result.value.stages;
    expect(text.slice(match?.start, match?.end)).toBe('{ $match: { a: 1 } }');
    expect(match?.field.key).toBe('$match');
    expect(text.slice(limit?.field.valueStart, limit?.field.valueEnd)).toBe('5');
    expect(result.value.start).toBe(0);
    expect(result.value.end).toBe(text.length);
  });

  it('reads the empty pipeline and trailing commas', () => {
    expect(stages('[]').stages).toEqual([]);
    expect(stages('[ { $limit: 1 }, ]').stages).toHaveLength(1);
  });

  it('refuses text that is not an array of one-field $ documents', () => {
    expect(failure('{ $match: {} }')).toMatchObject({ code: 'notAPipeline', offset: 0 });
    expect(failure('[ 5 ]')).toMatchObject({ code: 'notAStage', offset: 2 });
    expect(failure('[ {} ]')).toMatchObject({ code: 'notAStage', offset: 2 });
    expect(failure('[ { match: {} } ]')).toMatchObject({ code: 'notAStage', offset: 4 });
    expect(failure('[ { $match: {}, $limit: 1 } ]')).toMatchObject({
      code: 'notAStage',
      offset: 16,
      length: 6,
    });
    expect(failure('[ { $oid: "0123456789abcdef01234567" } ]')).toMatchObject({
      code: 'notAStage',
    });
    expect(failure('[ { $limit: 1 } ] x')).toMatchObject({ code: 'trailingInput' });
  });

  it('keeps reading nested documents with their own fields', () => {
    const [facet] = documents('[ { $facet: { a: [ { $match: { x: 1, y: 2 } } ] } } ]');
    expect(facet?.fields[0]?.[0]).toBe('$facet');
  });

  it('reads any value as a stage body', () => {
    expect(parseQueryValue(' "$tags" ')).toEqual({
      ok: true,
      value: { type: 'string', value: '$tags' },
    });
    expect(parseQueryValue('5 6')).toMatchObject({ ok: false, error: { code: 'trailingInput' } });
  });
});

describe('pipeline text', () => {
  const sample: PipelineStage[] = [
    { operator: '$match', body: '{ status: "A" }', enabled: true },
    {
      operator: '$group',
      body: '{\n  _id: "$cust",\n  total: { $sum: "$amount" }\n}',
      enabled: true,
    },
    { operator: '$limit', body: '5', enabled: false },
    { operator: '$sort', body: '{\n  total: -1\n}', enabled: false },
  ];

  it('writes stages on their own lines, disabled ones commented out', () => {
    expect(pipelineText(sample)).toBe(
      [
        '[',
        '  { $match: { status: "A" } },',
        '  { $group: {',
        '      _id: "$cust",',
        '      total: { $sum: "$amount" }',
        '    } },',
        '  // { $limit: 5 },',
        '  // { $sort: {',
        '  //     total: -1',
        '  //   } },',
        ']',
      ].join('\n'),
    );
    expect(pipelineText([])).toBe('[]');
  });

  it('reads its own text back to the same stages', () => {
    const read = stages(pipelineText(sample));
    expect(bare(read.stages)).toEqual(sample);
    expect(read.otherComments).toBe(0);
    expect(pipelineText(bare(read.stages))).toBe(pipelineText(sample));
  });

  it('writes only enabled stages for the server', () => {
    expect(bare(stages(enabledPipelineText(sample)).stages)).toEqual(sample.slice(0, 2));
  });

  it('reads commented-out stages as stages that are off, in place', () => {
    const read = stages(`[
      // { $match: { a: 1 } },
      { $limit: 1 },
      // { $skip: 2 },
      // { $sort: { a: 1 } }
    ]`);
    expect(read.stages.map(({ operator, enabled }) => [operator, enabled])).toEqual([
      ['$match', false],
      ['$limit', true],
      ['$skip', false],
      ['$sort', false],
    ]);
  });

  it('counts comments that are not stages', () => {
    const read = stages(`// my pipeline
    [
      /* first */ { $limit: 1 }, // the end
    ]`);
    expect(read.stages).toHaveLength(1);
    expect(read.otherComments).toBe(3);
  });

  it('keeps comments inside a stage body', () => {
    const read = stages('[ { $match: { a: 1 /* one */ } } ]');
    expect(read.stages[0]?.body).toBe('{ a: 1 /* one */ }');
  });

  it('does not move the lines of a string continued over a line break', () => {
    const body = '"a\\\n  b"';
    const read = stages(pipelineText([{ operator: '$count', body, enabled: true }]));
    expect(read.stages[0]?.body).toBe(body);
  });

  it('quotes operators that are not identifiers', () => {
    expect(stageText({ operator: '$a-b', body: '1' })).toBe('{ "$a-b": 1 }');
  });
});

describe('write stages', () => {
  it('finds $out and $merge, and where they write', () => {
    expect(writeTarget(documents('[ { $match: {} }, { $out: "copy" } ]'))).toEqual({
      operator: '$out',
      index: 1,
      collection: 'copy',
    });
    expect(writeTarget(documents('[ { $out: { db: "other", coll: "copy" } } ]'))).toEqual({
      operator: '$out',
      index: 0,
      database: 'other',
      collection: 'copy',
    });
    expect(writeTarget(documents('[ { $merge: "into" } ]'))).toMatchObject({
      operator: '$merge',
      collection: 'into',
    });
    expect(
      writeTarget(documents('[ { $merge: { into: { db: "d", coll: "c" }, on: "_id" } } ]')),
    ).toMatchObject({ database: 'd', collection: 'c' });
    expect(writeTarget(documents('[ { $match: { $out: 1 } } ]'))).toBeUndefined();
  });

  it('finds write stages nested anywhere', () => {
    const [facet] = documents('[ { $facet: { a: [ { $out: "x" } ] } } ]');
    const [match] = documents('[ { $match: { a: 1 } } ]');
    expect(facet && mentionsWriteStage(facet)).toBe(true);
    expect(match && mentionsWriteStage(match)).toBe(false);
  });
});

describe('field inference', () => {
  const input = ['_id', 'name', 'address', 'address.city', 'tags', 'amount'];
  const out = (text: string, from: string[] | 'unknown' = input) => {
    const [stage] = documents(`[ ${text} ]`);
    if (!stage) throw new Error('no stage');
    return stageOutputFields(stage, from === 'unknown' ? undefined : from);
  };

  it('passes fields through filtering and ordering stages', () => {
    expect(out('{ $match: { a: 1 } }')).toEqual(input);
    expect(out('{ $sort: { a: 1 } }', 'unknown')).toBeUndefined();
  });

  it('adds and removes fields', () => {
    expect(out('{ $set: { total: 1, "x.y": 2 } }')).toEqual([...input, 'total', 'x', 'x.y']);
    expect(out('{ $unset: ["address", "tags"] }')).toEqual(['_id', 'name', 'amount']);
    expect(out('{ $unset: "name" }')).toEqual(input.filter((path) => path !== 'name'));
    expect(out('{ $lookup: { from: "o", as: "orders" } }')).toEqual([...input, 'orders']);
    expect(out('{ $unwind: { path: "$tags", includeArrayIndex: "i" } }')).toEqual([...input, 'i']);
  });

  it('works out projections', () => {
    expect(out('{ $project: { name: 1, address: 1 } }')).toEqual([
      '_id',
      'name',
      'address',
      'address.city',
    ]);
    expect(out('{ $project: { _id: 0, label: { $concat: ["$name"] } } }')).toEqual(['label']);
    expect(out('{ $project: { tags: 0, address: false } }')).toEqual(['_id', 'name', 'amount']);
  });

  it('knows the output of grouping stages whatever their input', () => {
    expect(out('{ $group: { _id: "$name", n: { $sum: 1 } } }', 'unknown')).toEqual(['_id', 'n']);
    expect(out('{ $count: "total" }', 'unknown')).toEqual(['total']);
    expect(out('{ $sortByCount: "$name" }', 'unknown')).toEqual(['_id', 'count']);
    expect(out('{ $bucket: { groupBy: "$amount", boundaries: [0, 10] } }')).toEqual([
      '_id',
      'count',
    ]);
    expect(out('{ $facet: { a: [], b: [] } }')).toEqual(['a', 'b']);
  });

  it('follows a new root into a sub-document', () => {
    expect(out('{ $replaceRoot: { newRoot: "$address" } }')).toEqual(['city']);
    expect(out('{ $replaceWith: { a: "$name", b: 1 } }')).toEqual(['a', 'b']);
    expect(out('{ $replaceWith: { $mergeObjects: ["$a", "$b"] } }')).toBeUndefined();
  });

  it('chains stages, staying unknown until a stage defines its output', () => {
    const list = documents(
      '[ { $collStats: {} }, { $match: {} }, { $group: { _id: 1 } }, { $set: { a: 1 } } ]',
    );
    expect(pipelineFields(list, input)).toEqual([undefined, undefined, ['_id'], ['_id', 'a']]);
  });
});
