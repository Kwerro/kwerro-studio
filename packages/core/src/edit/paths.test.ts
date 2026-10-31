// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { BsonDocument } from '../ejson/value';
import { parseDocumentText } from './document-text';
import { inlineLiteralText } from './literal-text';
import { addField, appendItem, removeAt, renameAt, setValueAt, valueAt } from './paths';

function doc(text: string): BsonDocument {
  const parsed = parseDocumentText(text);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return parsed.value;
}

const text = (document: BsonDocument) => inlineLiteralText(document);
const int = (value: string) => ({ type: 'int32' as const, value });

describe('paths', () => {
  const start = doc('{ a: 1, b: { c: [1, { d: 2 }] }, e: 3 }');

  it('reads values by field names and positions', () => {
    expect(valueAt(start, ['b', 'c', 1, 'd'])).toEqual(int('2'));
    expect(valueAt(start, ['b', 'c', 5])).toBeUndefined();
    expect(valueAt(start, ['a', 'x'])).toBeUndefined();
  });

  it('sets a value where it stands, leaving the original untouched', () => {
    const changed = setValueAt(start, ['b', 'c', 1, 'd'], int('9'));
    expect(text(changed)).toBe('{ a: 1, b: { c: [1, { d: 9 }] }, e: 3 }');
    expect(text(start)).toBe('{ a: 1, b: { c: [1, { d: 2 }] }, e: 3 }');
    expect(() => setValueAt(start, ['missing'], int('1'))).toThrow();
  });

  it('removes fields and array items', () => {
    expect(text(removeAt(start, ['a']))).toBe('{ b: { c: [1, { d: 2 }] }, e: 3 }');
    expect(text(removeAt(start, ['b', 'c', 0]))).toBe('{ a: 1, b: { c: [{ d: 2 }] }, e: 3 }');
  });

  it('renames a field in place and refuses a name that is taken', () => {
    expect(text(renameAt(start, ['a'], 'z'))).toBe('{ z: 1, b: { c: [1, { d: 2 }] }, e: 3 }');
    expect(() => renameAt(start, ['a'], 'e')).toThrow('taken');
  });

  it('adds fields and array items at the end', () => {
    expect(text(addField(start, ['b'], 'f', int('4')))).toBe(
      '{ a: 1, b: { c: [1, { d: 2 }], f: 4 }, e: 3 }',
    );
    expect(text(appendItem(start, ['b', 'c'], int('7')))).toBe(
      '{ a: 1, b: { c: [1, { d: 2 }, 7] }, e: 3 }',
    );
    expect(() => addField(start, [], 'a', int('4'))).toThrow('taken');
  });
});
