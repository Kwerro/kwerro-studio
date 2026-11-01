// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { completionSpot, type QueryPart } from '@burrowly/core';
import { completionItems } from './completion-items';
import type { CompletionSource } from './completion-registry';

const source = (kind: QueryPart | 'script' = 'filter', collection = 'users'): CompletionSource => ({
  kind,
  collection,
  collections: [collection, 'orders', 'customers'],
  sampled: 200,
  fields: [
    { path: '_id', count: 200, types: [{ type: 'objectId', count: 200 }] },
    { path: 'createdAt', count: 150, types: [{ type: 'date', count: 150 }] },
    { path: 'address', count: 100, types: [{ type: 'object', count: 100 }] },
    { path: 'address.city', count: 100, types: [{ type: 'string', count: 100 }] },
    { path: 'orders', count: 50, types: [{ type: 'array', count: 50 }] },
    {
      path: 'orders.sku',
      count: 50,
      types: [
        { type: 'string', count: 40 },
        { type: 'null', count: 10 },
      ],
    },
    { path: 'first name', count: 10, types: [{ type: 'string', count: 10 }] },
  ],
});

/** Items at the `|` in the text. */
function items(textWithCursor: string, from: CompletionSource = source()) {
  const offset = textWithCursor.indexOf('|');
  if (from.kind === 'stage' || from.kind === 'pipeline') {
    throw new Error('pipeline sources have their own tests');
  }
  const spot = completionSpot(textWithCursor.replace('|', ''), offset, from.kind);
  return completionItems(spot, from);
}

const labels = (list: ReturnType<typeof items>) => list.map((item) => item.label);

describe('completionItems', () => {
  it('offers field names with their types and share, then top-level operators', () => {
    const list = items('{ |');
    expect(labels(list).slice(0, 7)).toEqual([
      '_id',
      'createdAt',
      'address',
      'address.city',
      'orders',
      'orders.sku',
      'first name',
    ]);
    expect(list.find((item) => item.label === 'orders.sku')).toMatchObject({
      kind: 'field',
      insertText: 'orders.sku',
      detail: 'string | null · in 25% of sampled documents',
    });
    // A name the parser cannot read bare is quoted, unless the user opened the quote.
    expect(list.find((item) => item.label === 'first name')?.insertText).toBe('"first name"');
    expect(items('{ "fir|').find((item) => item.label === 'first name')?.insertText).toBe(
      'first name',
    );
    expect(labels(list)).toEqual(expect.arrayContaining(['$and', '$or', '$expr']));
    expect(list.find((item) => item.label === '$or')).toMatchObject({
      insertText: '\\$or: [{ $0 }]',
      snippet: true,
    });
  });

  it('offers comparison operators inside a field’s document', () => {
    const list = items('{ age: { |');
    expect(labels(list)).toEqual(expect.arrayContaining(['$gt', '$in', '$exists', '$elemMatch']));
    expect(list.every((item) => item.kind === 'operator')).toBe(true);
  });

  it('offers an array’s element fields inside $elemMatch', () => {
    expect(labels(items('{ orders: { $elemMatch: { |'))).toEqual(
      expect.arrayContaining(['sku', '$eq']),
    );
  });

  it('offers helpers as values, the one for the field’s type first', () => {
    const list = items('{ createdAt: { $gte: |');
    const preferred = list.filter((item) => item.preselect);
    expect(labels(preferred)).toEqual(['ISODate']);
    expect(list.find((item) => item.label === 'ISODate')).toMatchObject({
      kind: 'helper',
      insertText: 'ISODate("$1")',
      snippet: true,
    });
    expect(labels(items('{ _id: |').filter((item) => item.preselect))).toEqual(['ObjectId']);
    expect(labels(items('{ _id: |'))).toEqual(
      expect.arrayContaining(['ObjectId', 'NumberLong', 'UUID', 'new Date', 'true', 'null']),
    );
  });

  it('offers type names for $type and booleans for $exists', () => {
    expect(items('{ a: { $type: |').find((item) => item.label === 'date')?.insertText).toBe(
      '"date"',
    );
    expect(items('{ a: { $type: "da|').find((item) => item.label === 'date')?.insertText).toBe(
      'date',
    );
    expect(labels(items('{ a: { $exists: |'))).toEqual(['true', 'false']);
  });

  it('offers 1 and 0 in a projection, and 1 and -1 in a sort', () => {
    expect(labels(items('{ name: |', source('projection')))).toEqual(
      expect.arrayContaining(['1', '0', '$slice']),
    );
    expect(labels(items('{ name: |', source('sort')))).toEqual(['1', '-1']);
  });

  it('offers a whole query, the collection and the chain’s methods in a script', () => {
    expect(items('|', source('script'))).toEqual([
      expect.objectContaining({ label: 'db.users.find(…)', insertText: 'db.users.find({ $0 })' }),
    ]);
    expect(items('|', source('script', 'first names'))[0]?.insertText).toBe(
      'db.getCollection("first names").find({ $0 })',
    );
    expect(labels(items('db.|', source('script')))).toEqual(['users', 'orders', 'customers']);
    expect(items('db.|', source('script'))[0]?.sortText).toBe('0');
    expect(labels(items('db.users.find({}).|', source('script')))).toEqual([
      'sort',
      'projection',
      'skip',
      'limit',
    ]);
    expect(labels(items('db.users.find({ |', source('script')))).toContain('createdAt');
  });

  it('offers nothing inside strings that are values, and inside comments', () => {
    expect(items('{ name: "Ad|')).toEqual([]);
    expect(items('{ // note |')).toEqual([]);
  });
});
