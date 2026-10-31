// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical } from '../ejson/value';
import { sameValue } from './diff';
import { editableTypes, inputForType, inputText, takesNoText, valueFromInput } from './value-input';

describe('valueFromInput', () => {
  it('reads plain text for the common types', () => {
    expect(valueFromInput(' hi ', 'string')).toEqual({
      ok: true,
      value: { type: 'string', value: ' hi ' },
    });
    expect(valueFromInput('42', 'int32')).toEqual({
      ok: true,
      value: { type: 'int32', value: '42' },
    });
    expect(valueFromInput('9223372036854775807', 'int64')).toMatchObject({ ok: true });
    expect(valueFromInput('5', 'double')).toEqual({
      ok: true,
      value: { type: 'double', value: '5.0' },
    });
    expect(valueFromInput('NaN', 'double')).toMatchObject({ ok: true });
    expect(valueFromInput('1.10', 'decimal128')).toEqual({
      ok: true,
      value: { type: 'decimal128', value: '1.10' },
    });
    expect(valueFromInput('TRUE', 'boolean')).toEqual({
      ok: true,
      value: { type: 'boolean', value: true },
    });
    expect(valueFromInput('2024-05-01T10:30:00Z', 'date')).toEqual({
      ok: true,
      value: { type: 'date', ms: '1714559400000' },
    });
    expect(valueFromInput('0', 'date')).toEqual({ ok: true, value: { type: 'date', ms: '0' } });
    expect(valueFromInput('65F0A1B2C3D4E5F6A7B8C9D0', 'objectId')).toEqual({
      ok: true,
      value: { type: 'objectId', hex: '65f0a1b2c3d4e5f6a7b8c9d0' },
    });
    expect(valueFromInput('ignored', 'null')).toEqual({ ok: true, value: { type: 'null' } });
  });

  it('reads shell syntax for the others, which must be of the chosen type', () => {
    expect(valueFromInput('{ a: 1 }', 'document')).toMatchObject({ ok: true });
    expect(valueFromInput('', 'array')).toEqual({ ok: true, value: { type: 'array', items: [] } });
    expect(valueFromInput('UUID("01234567-89ab-cdef-fedc-ba9876543210")', 'binary')).toMatchObject({
      ok: true,
    });
    expect(valueFromInput('/^a/i', 'regex')).toMatchObject({ ok: true });
    expect(valueFromInput('Timestamp(1, 2)', 'timestamp')).toMatchObject({ ok: true });
    expect(valueFromInput('[1]', 'document')).toEqual({ ok: false, error: 'notThisType' });
    // The wrapper cannot be escaped to add other fields.
    expect(valueFromInput('1 }, x: { y: 2', 'document')).toEqual({
      ok: false,
      error: 'notThisType',
    });
  });

  it('explains what is wrong', () => {
    expect(valueFromInput('4.5', 'int32')).toEqual({ ok: false, error: 'notAnInteger' });
    expect(valueFromInput('2147483648', 'int32')).toEqual({ ok: false, error: 'outOfRange' });
    expect(valueFromInput('abc', 'double')).toEqual({ ok: false, error: 'notANumber' });
    expect(valueFromInput('1e9999', 'decimal128')).toMatchObject({ ok: true });
    expect(valueFromInput('x', 'decimal128')).toEqual({ ok: false, error: 'notADecimal' });
    expect(valueFromInput('yes', 'boolean')).toEqual({ ok: false, error: 'notABoolean' });
    expect(valueFromInput('2024-02-30', 'date')).toEqual({ ok: false, error: 'notADate' });
    expect(valueFromInput('123', 'objectId')).toEqual({ ok: false, error: 'notAnObjectId' });
  });
});

describe('inputText', () => {
  it('round-trips every editable type through its input box', () => {
    const document = parseCanonical(
      JSON.stringify({
        string: 'a b',
        int32: { $numberInt: '1' },
        int64: { $numberLong: '2' },
        double: { $numberDouble: '3.0' },
        decimal128: { $numberDecimal: '4.00' },
        boolean: false,
        date: { $date: { $numberLong: '1700000000123' } },
        objectId: { $oid: '65f0a1b2c3d4e5f6a7b8c9d0' },
        null: null,
        document: { x: [1] },
        array: [{ y: 'z' }],
        binary: { $binary: { base64: 'AQID', subType: '05' } },
        regex: { $regularExpression: { pattern: 'a/b', options: 'i' } },
        timestamp: { $timestamp: { t: 1, i: 2 } },
        minKey: { $minKey: 1 },
        maxKey: { $maxKey: 1 },
      }),
    );
    if (document.type !== 'document') throw new Error('not a document');
    for (const [type, value] of document.fields) {
      expect(editableTypes).toContain(type);
      const back = valueFromInput(inputText(value), value.type);
      expect(back.ok && sameValue(back.value, value)).toBe(true);
    }
  });

  it('keeps the text across a type change when it still fits', () => {
    expect(inputForType('5', 'double')).toBe('5');
    expect(inputForType('abc', 'int32')).toBe('');
    expect(inputForType('abc', 'document')).toBe('{}');
    expect(inputForType('5', 'null')).toBe('');
    expect(takesNoText('maxKey')).toBe(true);
  });
});
