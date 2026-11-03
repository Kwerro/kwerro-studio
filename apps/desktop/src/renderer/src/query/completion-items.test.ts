// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  CHAIN_METHODS,
  completionSpot,
  SCRIPT_OPERATIONS,
  type ChainMethod,
  type QueryPart,
  type ScriptOperation,
  type ValueKind,
} from '@burrowly/core';
import { en } from '../i18n/en';
import { completionItems, kindText, methodHelp, operatorDoc } from './completion-items';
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
    const afterDb = items('db.|', source('script'));
    expect(labels(afterDb).slice(0, 3)).toEqual(['users', 'orders', 'customers']);
    expect(afterDb[0]?.sortText).toBe('0');
    expect(labels(items('db.users.find({}).|', source('script')))).toEqual(
      expect.arrayContaining(['sort', 'projection', 'skip', 'limit', 'hint', 'explain']),
    );
    expect(labels(items('db.users.find({ |', source('script')))).toContain('createdAt');
  });

  it('offers every method with its signature and help, and a snippet for its arguments', () => {
    const afterDb = items('db.|', source('script'));
    const getUser = afterDb.find((item) => item.label === 'getUser');
    expect(getUser).toMatchObject({
      kind: 'method',
      insertText: 'getUser("$0")',
      detail: 'db.getUser(name, options?)',
    });
    expect(getUser?.sortText?.startsWith('2')).toBe(true);
    expect(afterDb.find((item) => item.label === 'runCommand')?.insertText).toBe(
      'runCommand({ $1: 1 })',
    );
    const methods = items('db.users.|', source('script'));
    expect(methods.find((item) => item.label === 'find')?.insertText).toBe('find({ $0 })');
    expect(methods.find((item) => item.label === 'aggregate')?.insertText).toBe('aggregate([$0])');
    expect(methods.find((item) => item.label === 'distinct')?.insertText).toBe('distinct("$0")');
    expect(methods.find((item) => item.label === 'getIndexes')?.insertText).toBe('getIndexes()');
    expect(methods.find((item) => item.label === 'count')?.documentation).toMatch(/Deprecated/);
    const chain = items('db.users.find({}).|', source('script'));
    expect(chain.find((item) => item.label === 'count')).toMatchObject({
      detail: 'count(applySkipLimit?)',
    });
    expect(chain.find((item) => item.label === 'limit')?.insertText).toBe('limit($0)');
    expect(chain.find((item) => item.label === 'sort')?.insertText).toBe('sort({ $0 })');
  });

  it('offers options with what each takes, and fixed values quoted as text', () => {
    const options = items('db.users.find({}, {}, { |', source('script'));
    expect(options.find((item) => item.label === 'maxTimeMS')).toMatchObject({
      kind: 'property',
      insertText: 'maxTimeMS: $0',
      detail: 'Option: a whole number of 0 or more',
    });
    expect(items('db.users.find({}, {}, { "max|', source('script'))[0]?.insertText).not.toContain(
      ':',
    );
    const modes = items('db.users.find().readPref(|', source('script'));
    expect(modes.find((item) => item.label === 'secondary')?.insertText).toBe('"secondary"');
    expect(
      items('db.users.find().readPref("|', source('script')).find(
        (item) => item.label === 'secondary',
      )?.insertText,
    ).toBe('secondary');
    expect(labels(items('db.users.find().returnKey(|', source('script')))).toEqual([
      'true',
      'false',
    ]);
    expect(
      items('db.users.find().explain(|', source('script')).find(
        (item) => item.label === 'executionStats',
      )?.documentation,
    ).toBeDefined();
  });

  it('offers field names as text for distinct', () => {
    expect(
      items('db.users.distinct(|', source('script')).find((item) => item.label === 'first name')
        ?.insertText,
    ).toBe('"first name"');
    expect(
      items('db.users.distinct("ad|', source('script')).find(
        (item) => item.label === 'address.city',
      )?.insertText,
    ).toBe('address.city');
  });

  it('offers update operators, then fields inside them, and list snippets', () => {
    const update = items('db.users.updateOne({}, { $|', source('script'));
    expect(labels(update)).toEqual(expect.arrayContaining(['$set', '$inc', '$push', '$unset']));
    expect(update.find((item) => item.label === '$set')?.insertText).toBe('\\$set: { $0 }');
    expect(labels(items('db.users.updateOne({}, { $set: { |', source('script')))).toContain(
      'createdAt',
    );
    expect(labels(items('db.users.createIndex({ |', source('script')))).toContain('createdAt');
    const methods = items('db.users.|', source('script'));
    expect(methods.find((item) => item.label === 'insertMany')?.insertText).toBe(
      'insertMany([{ $0 }])',
    );
    expect(methods.find((item) => item.label === 'bulkWrite')?.insertText).toBe(
      'bulkWrite([{ $0 }])',
    );
    expect(methods.find((item) => item.label === 'updateMany')?.detail).toBe(
      'updateMany(filter, update, options?)',
    );
    expect(operatorDoc('$inc')).toMatch(/Adds to a number/);
  });

  it('has help for every operation, chain method, value kind and offered operator', () => {
    for (const name of Object.keys(SCRIPT_OPERATIONS) as ScriptOperation[]) {
      expect(Object.hasOwn(en, `script.doc.${name}`), name).toBe(true);
      expect(methodHelp({ scope: 'operation', name }).doc).toBeTruthy();
    }
    for (const name of Object.keys(CHAIN_METHODS) as ChainMethod[]) {
      expect(Object.hasOwn(en, `script.doc.chain.${name}`), name).toBe(true);
    }
    const kinds: Extract<ValueKind, string>[] = [
      'document',
      'pipeline',
      'array',
      'string',
      'count',
      'boolean',
      'sort',
      'hint',
      'command',
      'documentOrBoolean',
      'readConcern',
      'verbosity',
      'timestamp',
      'update',
      'replacement',
      'updateOrReplacement',
      'documents',
      'documentOrDocuments',
      'bulkOperations',
      'indexNames',
      'nameOrDocument',
      'profilingLevel',
      'opid',
      'writeConcern',
      'any',
    ];
    for (const kind of kinds) expect(Object.hasOwn(en, `script.kind.${kind}`), kind).toBe(true);
    expect(kindText({ oneOf: ['a', 'b'] })).toBe('one of "a", "b"');
    expect(operatorDoc('$gt')).toBe('Greater than the value.');
    expect(operatorDoc('$frobnicate')).toBeUndefined();
  });

  it('offers nothing inside strings that are values, and inside comments', () => {
    expect(items('{ name: "Ad|')).toEqual([]);
    expect(items('{ // note |')).toEqual([]);
  });
});
