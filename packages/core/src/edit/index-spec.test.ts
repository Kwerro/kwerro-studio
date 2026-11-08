// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { IndexSpec } from '@burrowly/shared';
import { checkIndexSpec, defaultIndexName, indexKeyValue, indexScriptText } from './index-spec';

const problems = (spec: IndexSpec) => checkIndexSpec(spec).map(({ problem }) => problem);
const on = (field: string, kind: IndexSpec['keys'][number]['kind'] = '1') => ({ field, kind });

describe('checkIndexSpec', () => {
  it('accepts every kind of index the dialog builds', () => {
    const fine: IndexSpec[] = [
      { keys: [on('a')] },
      { keys: [on('a'), on('b', '-1')], unique: true },
      { keys: [on('tags')] },
      {
        keys: [on('body', 'text'), on('title', 'text')],
        weights: '{ title: 10 }',
        defaultLanguage: 'english',
      },
      { keys: [on('place', '2dsphere')] },
      { keys: [on('user', 'hashed')] },
      { keys: [on('$**')], wildcardProjection: '{ secret: 0 }' },
      { keys: [on('meta.$**')] },
      { keys: [on('createdAt')], expireAfterSeconds: 3600 },
      {
        keys: [on('a')],
        partialFilterExpression: '{ status: "A" }',
        collation: '{ locale: "fr" }',
      },
      { keys: [on('a')], sparse: true, hidden: true },
    ];
    for (const spec of fine) expect(problems(spec)).toEqual([]);
  });

  it('refuses keys that are empty, start with $, repeat, or are too many', () => {
    expect(problems({ keys: [] })).toEqual(['noKeys']);
    expect(problems({ keys: [on('')] })).toEqual(['emptyField']);
    expect(problems({ keys: [on('a..b')] })).toEqual(['emptyField']);
    expect(problems({ keys: [on('$a')] })).toEqual(['dollarField']);
    expect(problems({ keys: [on('a.$**.b')] })).toEqual(['dollarField']);
    expect(problems({ keys: [on('a'), on('a', '-1')] })).toEqual(['duplicateField']);
    expect(problems({ keys: Array.from({ length: 33 }, (_, i) => on(`f${i}`)) })).toEqual([
      'tooManyKeys',
    ]);
  });

  it('refuses the combinations no server builds', () => {
    expect(problems({ keys: [on('a', 'hashed'), on('b', 'hashed')] })).toEqual(['manyHashed']);
    expect(problems({ keys: [on('a', 'hashed')], unique: true })).toEqual(['hashedUnique']);
    expect(problems({ keys: [on('$**', 'text')] })).toEqual(['wildcardKind']);
    expect(problems({ keys: [on('$**')], unique: true })).toEqual(['wildcardUnique']);
    expect(problems({ keys: [on('a.$**')], wildcardProjection: '{ b: 1 }' })).toEqual([
      'wildcardProjectionOnly',
    ]);
    expect(problems({ keys: [on('a'), on('b')], expireAfterSeconds: 60 })).toEqual(['ttlCompound']);
    expect(problems({ keys: [on('a', 'text')], expireAfterSeconds: 60 })).toEqual(['ttlKind']);
    expect(problems({ keys: [on('a')], expireAfterSeconds: -1 })).toEqual(['ttlRange']);
    expect(problems({ keys: [on('a')], expireAfterSeconds: 1.5 })).toEqual(['ttlRange']);
    expect(
      problems({ keys: [on('a')], sparse: true, partialFilterExpression: '{ a: 1 }' }),
    ).toEqual(['sparsePartial']);
    expect(problems({ keys: [on('_id')], unique: true })).toEqual(['idOptions']);
    expect(problems({ keys: [on('a')], weights: '{ a: 2 }' })).toEqual(['weightsWithoutText']);
    expect(problems({ keys: [on('a')], defaultLanguage: 'french' })).toEqual([
      'languageWithoutText',
    ]);
  });

  it('says which document option does not parse', () => {
    expect(checkIndexSpec({ keys: [on('a')], partialFilterExpression: '{ a: ' })).toEqual([
      { problem: 'invalidDocument', option: 'partialFilterExpression' },
    ]);
    expect(checkIndexSpec({ keys: [on('a')], collation: 'fr' })).toEqual([
      { problem: 'invalidDocument', option: 'collation' },
    ]);
  });

  it('places a key problem on its key', () => {
    expect(checkIndexSpec({ keys: [on('a'), on('$b')] })).toEqual([
      { problem: 'dollarField', key: 1 },
    ]);
  });
});

describe('index names and text', () => {
  it('names an index as the server does', () => {
    expect(defaultIndexName([on('a'), on('b', '-1')])).toBe('a_1_b_-1');
    expect(defaultIndexName([on('body', 'text')])).toBe('body_text');
    expect(defaultIndexName([on('$**')])).toBe('$**_1');
    expect(indexKeyValue('-1')).toBe(-1);
    expect(indexKeyValue('2dsphere')).toBe('2dsphere');
  });

  it('writes the index as Script mode does, quoting names that need it', () => {
    expect(indexScriptText('orders', { keys: [on('a'), on('b', '-1')] })).toBe(
      'db.orders.createIndex({ a: 1, b: -1 })',
    );
    expect(
      indexScriptText('odd name', {
        keys: [on('a.b', 'hashed'), on('$**')],
        name: ' mine ',
        unique: true,
        expireAfterSeconds: 60,
        partialFilterExpression: ' { a: 1 } ',
        defaultLanguage: 'english',
      }),
    ).toBe(
      'db.getCollection("odd name").createIndex({ "a.b": "hashed", "$**": 1 }, { name: "mine", unique: true, expireAfterSeconds: 60, partialFilterExpression: { a: 1 }, default_language: "english" })',
    );
  });
});
