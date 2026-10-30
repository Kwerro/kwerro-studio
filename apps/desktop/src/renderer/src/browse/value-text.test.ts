// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical, type BsonValue } from '@burrowly/core';
import { typeLabel, valueText } from './value-text';

/** One value of every BSON type. */
const ALL_TYPES = parseCanonical(
  JSON.stringify([
    {},
    [],
    's',
    true,
    null,
    { $undefined: true },
    { $oid: '64b7f0f0f0f0f0f0f0f0f0f0' },
    { $numberInt: '1' },
    { $numberLong: '1' },
    { $numberDouble: '1.0' },
    { $numberDecimal: '1' },
    { $date: { $numberLong: '0' } },
    { $binary: { base64: 'AA==', subType: '00' } },
    { $regularExpression: { pattern: 'a', options: '' } },
    { $timestamp: { t: 1, i: 1 } },
    { $minKey: 1 },
    { $maxKey: 1 },
    { $code: 'x' },
    { $symbol: 's' },
    { $dbPointer: { $ref: 'c', $id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f0' } } },
  ]),
);

describe('typeLabel', () => {
  it('names every BSON type', () => {
    const items = (ALL_TYPES as Extract<BsonValue, { type: 'array' }>).items;
    expect(new Set(items.map((value) => value.type)).size).toBe(20);
    for (const value of items) expect(typeLabel(value)).not.toMatch(/^type\./);
  });
});

describe('valueText', () => {
  it('summarises containers by size', () => {
    expect(valueText(parseCanonical('{"a":1,"b":2}'))).toBe('{ 2 fields }');
    expect(valueText(parseCanonical('{"a":1}'))).toBe('{ 1 field }');
    expect(valueText(parseCanonical('[1]'))).toBe('[ 1 item ]');
    expect(valueText(parseCanonical('[]'))).toBe('[ 0 items ]');
  });
});
