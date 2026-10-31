// SPDX-License-Identifier: GPL-3.0-or-later

import { Int32, Long } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { diffDocuments, documentId, parseDocumentText, type BsonDocument } from '@burrowly/core';
import { holdsIntegerLikeNames, planUpdate } from './update-plan';

function doc(text: string): BsonDocument {
  const parsed = parseDocumentText(text);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return parsed.value;
}

function plan(before: string, after: string) {
  const original = doc(before);
  const edited = doc(after);
  return planUpdate(documentId(original)!, original, edited, diffDocuments(original, edited));
}

describe('planUpdate', () => {
  it('sets and unsets dotted paths, guarded by the old value and type of each', () => {
    const { filter, update } = plan(
      '{ _id: 1, a: { b: 1 }, list: [1, 2], old: "x" }',
      '{ _id: 1, a: { b: NumberLong(2) }, list: [1, 3], extra: true }',
    );
    expect(update).toEqual({
      $set: { 'a.b': Long.fromNumber(2), 'list.1': new Int32(3), extra: true },
      $unset: { old: '' },
    });
    expect(filter['_id']).toEqual(new Int32(1));
    const checks = (filter['$expr'] as { $and: unknown[] }).$and;
    expect(checks).toHaveLength(4);
    // The removed field must still hold "x", as a string.
    expect(JSON.stringify(checks[0])).toContain('"string"');
    expect(JSON.stringify(checks[0])).toContain('{"$literal":"x"}');
    // The added field must still be missing.
    expect(JSON.stringify(checks[3])).toContain('"missing"');
    // Array steps check that the value is still an array.
    expect(JSON.stringify(checks[2])).toContain('$isArray');
  });

  it('widens to top-level fields and uses a pipeline for names dotted paths cannot reach', () => {
    const { update } = plan(
      '{ _id: 1, "a.b": 1, n: { "$x": 1 } }',
      '{ _id: 1, "a.b": 2, n: { "$x": 2 } }',
    );
    expect(update).toEqual([
      {
        $replaceWith: {
          $setField: {
            field: { $literal: 'n' },
            input: {
              $setField: {
                field: { $literal: 'a.b' },
                input: '$$ROOT',
                value: { $literal: new Int32(2) },
              },
            },
            value: { $literal: { $x: new Int32(2) } },
          },
        },
      },
    ]);
  });

  it('removes unusual names with $unsetField', () => {
    const { update } = plan('{ _id: 1, $gone: 1 }', '{ _id: 1 }');
    expect(update).toEqual([
      { $replaceWith: { $unsetField: { field: { $literal: '$gone' }, input: '$$ROOT' } } },
    ]);
  });

  it('refuses to compare values whose field order is unknown', () => {
    expect(() => plan('{ _id: 1, s: { w: 1, "2": 1 } }', '{ _id: 1, s: 1 }')).toThrow(
      /look like numbers/,
    );
    expect(() =>
      plan('{ _id: { "1": 1, x: 1 }, a: 1 }', '{ _id: { "1": 1, x: 1 }, a: 2 }'),
    ).toThrow(/look like numbers/);
    expect(holdsIntegerLikeNames(doc('{ a: [{ "0": 1 }] }'))).toBe(false);
    expect(holdsIntegerLikeNames(doc('{ a: [{ "0": 1, b: 2 }] }'))).toBe(true);
  });

  it('refuses deprecated values it would have to send, and checks undefined by type', () => {
    expect(() => plan('{ _id: 1, u: 1 }', '{ _id: 1, u: { $undefined: true } }')).toThrow(
      /deprecated type \(undefined\)/,
    );
    const { filter } = plan('{ _id: 1, u: { $undefined: true } }', '{ _id: 1, u: 1 }');
    expect(JSON.stringify(filter)).toContain('"undefined"');
    expect(JSON.stringify(filter)).not.toContain('{"$eq":["$$v",');
  });
});
