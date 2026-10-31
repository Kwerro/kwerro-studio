// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { BsonDocument, BsonValue } from '../ejson/value';
import { diffDocuments, documentId, sameValue } from './diff';
import { parseDocumentText } from './document-text';

function doc(text: string): BsonDocument {
  const parsed = parseDocumentText(text);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return parsed.value;
}

const value = (text: string): BsonValue => doc(`{ v: ${text} }`).fields[0]![1];

describe('sameValue', () => {
  it('compares by type and value, not by how the value was written', () => {
    expect(sameValue(value('1.0'), value('1.00'))).toBe(true);
    expect(sameValue(value('Double(1)'), value('1.0'))).toBe(true);
    expect(sameValue(value('NaN'), value('NaN'))).toBe(true);
    expect(sameValue(value('NumberLong("5")'), value('NumberLong(5)'))).toBe(true);
    expect(sameValue(value('BinData(0, "AQI=")'), value('HexData(0, "0102")'))).toBe(true);
    expect(sameValue(value('/a/mi'), value('/a/im'))).toBe(true);
    expect(sameValue(value('{ a: 1, b: 2 }'), value('{ b: 2, a: 1 }'))).toBe(true);
  });

  it('tells types and exact values apart', () => {
    expect(sameValue(value('5'), value('NumberLong("5")'))).toBe(false);
    expect(sameValue(value('5'), value('5.0'))).toBe(false);
    expect(sameValue(value('0.0'), value('-0.0'))).toBe(false);
    expect(sameValue(value('NumberDecimal("1.0")'), value('NumberDecimal("1.00")'))).toBe(false);
    expect(sameValue(value('[1, 2]'), value('[2, 1]'))).toBe(false);
    expect(sameValue(value('BinData(0, "AQI=")'), value('BinData(5, "AQI=")'))).toBe(false);
    expect(sameValue(value('{ a: 1 }'), value('{ a: 1, b: 2 }'))).toBe(false);
  });
});

describe('diffDocuments', () => {
  it('finds nothing when only the order or spelling changed', () => {
    expect(
      diffDocuments(
        doc('{ _id: 1, a: 1.5, b: { c: 1, d: 2 } }'),
        doc('{ b: { d: 2, c: 1 }, a: 1.50, _id: 1 }'),
      ),
    ).toEqual([]);
  });

  it('sets, adds and removes at the deepest path that changed', () => {
    const changes = diffDocuments(
      doc('{ _id: 1, name: "Ada", address: { city: "London", zip: "N1" }, old: true }'),
      doc(
        '{ _id: 1, name: "Ada", address: { city: "Paris", zip: "N1", country: "FR" }, added: 1 }',
      ),
    );
    expect(changes).toEqual([
      { kind: 'unset', path: ['old'], before: { type: 'boolean', value: true } },
      {
        kind: 'set',
        path: ['address', 'city'],
        value: { type: 'string', value: 'Paris' },
        before: { type: 'string', value: 'London' },
      },
      { kind: 'set', path: ['address', 'country'], value: { type: 'string', value: 'FR' } },
      { kind: 'set', path: ['added'], value: { type: 'int32', value: '1' } },
    ]);
  });

  it('changes array items in place, and sets arrays whose length changed', () => {
    expect(diffDocuments(doc('{ t: [1, { a: 1 }, 3] }'), doc('{ t: [1, { a: 2 }, 3] }'))).toEqual([
      {
        kind: 'set',
        path: ['t', 1, 'a'],
        value: { type: 'int32', value: '2' },
        before: { type: 'int32', value: '1' },
      },
    ]);
    expect(diffDocuments(doc('{ t: [1, 2, 3] }'), doc('{ t: [1, 3] }'))).toEqual([
      {
        kind: 'set',
        path: ['t'],
        value: value('[1, 3]'),
        before: value('[1, 2, 3]'),
      },
    ]);
  });

  it('records a type change as a set', () => {
    expect(diffDocuments(doc('{ n: 5 }'), doc('{ n: NumberLong(5) }'))).toEqual([
      { kind: 'set', path: ['n'], value: value('NumberLong("5")'), before: value('5') },
    ]);
  });

  it('leaves _id to the caller', () => {
    expect(diffDocuments(doc('{ _id: 1, a: 1 }'), doc('{ _id: 2, a: 1 }'))).toEqual([]);
    expect(documentId(doc('{ a: 1, _id: ObjectId("65f0a1b2c3d4e5f6a7b8c9d0") }'))).toEqual({
      type: 'objectId',
      hex: '65f0a1b2c3d4e5f6a7b8c9d0',
    });
    expect(documentId(doc('{ a: 1 }'))).toBeUndefined();
  });
});

describe('parseDocumentText', () => {
  it('accepts long documents and the deprecated undefined, which queries refuse', () => {
    const long = `{ s: "${'x'.repeat(200_000)}" }`;
    expect(parseDocumentText(long).ok).toBe(true);
    expect(parseDocumentText('{ u: { $undefined: true } }')).toEqual({
      ok: true,
      value: { type: 'document', fields: [['u', { type: 'undefined' }]] },
    });
    expect(parseDocumentText('{ u: { $undefined: false } }').ok).toBe(false);
  });
});
