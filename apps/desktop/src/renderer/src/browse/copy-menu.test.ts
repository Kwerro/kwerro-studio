// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { BsonValue } from '@burrowly/core';
import { copyMenu, copyTexts, documentsText, menuGroups, plainText } from './copy-menu';

const doc: BsonValue = {
  type: 'document',
  fields: [
    ['_id', { type: 'objectId', hex: '64b7f0f0f0f0f0f0f0f0f0f0' }],
    ['name', { type: 'string', value: 'Ann "A"' }],
    ['total', { type: 'int32', value: '7' }],
    ['at', { type: 'date', ms: '0' }],
    ['address', { type: 'document', fields: [['city', { type: 'string', value: 'Oslo' }]] }],
    ['tags', { type: 'array', items: [{ type: 'string', value: 'a' }] }],
  ],
};

describe('copyTexts', () => {
  it('copies a string plainly, as JSON, as a field, its key and its path', () => {
    expect(copyTexts(doc, ['name'], 'relaxed')).toMatchObject({
      value: 'Ann "A"',
      json: '"Ann \\"A\\""',
      field: '"name": "Ann \\"A\\""',
      key: 'name',
      path: 'name',
    });
  });

  it('copies typed values plainly and as Extended JSON in the view mode', () => {
    expect(copyTexts(doc, ['_id'], 'relaxed')).toMatchObject({
      value: '64b7f0f0f0f0f0f0f0f0f0f0',
      json: '{"$oid":"64b7f0f0f0f0f0f0f0f0f0f0"}',
    });
    expect(copyTexts(doc, ['total'], 'relaxed').json).toBe('7');
    expect(copyTexts(doc, ['total'], 'canonical').json).toBe('{"$numberInt":"7"}');
    expect(copyTexts(doc, ['at'], 'relaxed').json).toBe('{"$date":"1970-01-01T00:00:00.000Z"}');
  });

  it('copies nested fields and array items with their paths; an item has no field text', () => {
    expect(copyTexts(doc, ['address', 'city'], 'relaxed')).toMatchObject({
      value: 'Oslo',
      key: 'city',
      path: 'address.city',
    });
    const item = copyTexts(doc, ['tags', 0], 'relaxed');
    expect(item).toMatchObject({ value: 'a', key: '0', path: 'tags.0' });
    expect(item).not.toHaveProperty('field');
    expect(copyTexts(doc, ['address'], 'relaxed').json).toBe('{\n  "city": "Oslo"\n}');
  });

  it('copies only the document for the document itself', () => {
    const texts = copyTexts(doc, [], 'relaxed');
    expect(Object.keys(texts)).toEqual(['document']);
    expect(JSON.parse(texts.document)).toMatchObject({ name: 'Ann "A"', total: 7 });
  });

  it('shows documents and arrays as pretty JSON when copied plainly', () => {
    expect(plainText({ type: 'array', items: [] }, 'relaxed')).toBe('[]');
  });
});

describe('copyMenu and menuGroups', () => {
  it('groups the field items, then the document, with dividers', () => {
    const items = copyMenu(doc, ['name'], 'relaxed');
    expect(items.map((item) => [item.label, item.separator ?? false])).toEqual([
      ['Copy value', false],
      ['Copy value as JSON', false],
      ['Copy field', false],
      ['Copy key', false],
      ['Copy path', false],
      ['Copy document', true],
    ]);
    expect(copyMenu(doc, [], 'relaxed').map((item) => item.label)).toEqual(['Copy document']);
    expect(copyMenu(undefined, [], 'relaxed')).toEqual([]);
  });

  it('starts each non-empty group with a divider', () => {
    const one = { label: 'a', onSelect: () => undefined };
    const two = { label: 'b', onSelect: () => undefined };
    expect(menuGroups([one], [], [two]).map((item) => item.separator)).toEqual([true, true]);
  });
});

describe('documentsText', () => {
  it('writes the documents shown as one pretty JSON array, in the mode asked', () => {
    const two: BsonValue[] = [
      { type: 'document', fields: [['n', { type: 'int32', value: '1' }]] },
      { type: 'document', fields: [['n', { type: 'int32', value: '2' }]] },
    ];
    expect(documentsText(two, 'relaxed')).toBe('[\n  {\n    "n": 1\n  },\n  {\n    "n": 2\n  }\n]');
    expect(JSON.parse(documentsText(two, 'canonical'))).toEqual([
      { n: { $numberInt: '1' } },
      { n: { $numberInt: '2' } },
    ]);
    expect(documentsText([], 'relaxed')).toBe('[]');
  });
});
