// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { completionSpot, type QueryPart } from './completion';

/** The spot at the `|` in the text. */
function spot(textWithCursor: string, kind: QueryPart | 'script' = 'filter') {
  const offset = textWithCursor.indexOf('|');
  return completionSpot(textWithCursor.replace('|', ''), offset, kind);
}

describe('completionSpot in a filter', () => {
  it.each<[string, object]>([
    ['{ |', { at: 'key', part: 'filter', scope: 'top', prefix: '' }],
    ['{ na|', { at: 'key', scope: 'top', prefix: 'na', from: 2 }],
    ['{ name: 1, add|', { at: 'key', scope: 'top', prefix: 'add' }],
    ['{ address.ci|', { at: 'key', scope: 'top', prefix: 'address.ci' }],
    ['{ "addr|', { at: 'key', scope: 'top', prefix: 'addr', quoted: true, from: 3 }],
    ['{ $or: [{ |', { at: 'key', scope: 'top' }],
    ['{ $and: [{ a: 1 }, { na|', { at: 'key', scope: 'top', prefix: 'na' }],
    ['{ age: { |', { at: 'key', scope: 'operators', field: 'age' }],
    ['{ age: { $g|', { at: 'key', scope: 'operators', field: 'age', prefix: '$g' }],
    ['{ age: { $not: { $|', { at: 'key', scope: 'operators', field: 'age', prefix: '$' }],
    ['{ items: { $elemMatch: { sk|', { at: 'key', scope: 'elemMatch', field: 'items' }],
  ])('%s is a key', (text, expected) => {
    expect(spot(text)).toMatchObject(expected);
  });

  it.each<[string, object]>([
    ['{ _id: |', { at: 'value', key: '_id', field: '_id', prefix: '' }],
    ['{ _id: Obj|', { at: 'value', field: '_id', prefix: 'Obj', from: 7 }],
    ['{ at: { $gte: ISO|', { at: 'value', key: '$gte', field: 'at', prefix: 'ISO' }],
    ['{ tags: { $in: [|', { at: 'value', key: '$in', field: 'tags' }],
    ['{ tags: { $in: ["a", |', { at: 'value', key: '$in', field: 'tags' }],
    ['{ kind: { $type: "|', { at: 'value', key: '$type', quoted: true, prefix: '' }],
    ['{ a: { $exists: t|', { at: 'value', key: '$exists', prefix: 't' }],
  ])('%s is a value', (text, expected) => {
    expect(spot(text)).toMatchObject(expected);
  });

  it.each(['|', '{ a: "done", // a comment|', '{ a: /^x|', '{ a: ObjectId(|', '{ /* note |'])(
    '%s offers nothing',
    (text) => {
      expect(spot(text)).toEqual({ at: 'none' });
    },
  );

  it('skips strings, regexes and comments that are closed', () => {
    expect(spot('{ a: "{ b: 1 ", /* { */ c: /[}]/i, d|')).toMatchObject({
      at: 'key',
      scope: 'top',
      prefix: 'd',
    });
  });
});

describe('completionSpot in a projection and a sort', () => {
  it('offers fields as keys and directions as values', () => {
    expect(spot('{ na|', 'projection')).toMatchObject({ at: 'key', part: 'projection' });
    expect(spot('{ name: |', 'sort')).toMatchObject({ at: 'value', part: 'sort', key: 'name' });
  });
});

describe('completionSpot in a script', () => {
  it.each<[string, object]>([
    ['|', { at: 'statement', prefix: '' }],
    ['d|', { at: 'statement', prefix: 'd' }],
    ['db.|', { at: 'collection', prefix: '', from: 3 }],
    ['db.us|', { at: 'collection', prefix: 'us', from: 3 }],
    ['db.users.|', { at: 'method', methods: ['find'], prefix: '' }],
    ['db.users.fi|', { at: 'method', methods: ['find'], prefix: 'fi' }],
    ['db.getCollection("a b").|', { at: 'method', methods: ['find'] }],
    ['db.users.find({}).|', { at: 'method', methods: ['sort', 'projection', 'skip', 'limit'] }],
    [
      'db.users.find({}).sort({ a: 1 })\n  .li|',
      { at: 'method', methods: ['projection', 'skip', 'limit'], prefix: 'li' },
    ],
    ['db.users.find({ na|', { at: 'key', part: 'filter', scope: 'top', prefix: 'na' }],
    ['db.users.find({}, { na|', { at: 'key', part: 'projection', prefix: 'na' }],
    ['find({}).sort({ age: |', { at: 'value', part: 'sort', key: 'age' }],
    ['db.users.find({ at: ISODate(|', { at: 'none' }],
    ['db.users.find({})\n|', { at: 'statement', prefix: '' }],
    [
      'db.users.find({});\ndb.users.find({}).|',
      { at: 'method', methods: ['sort', 'projection', 'skip', 'limit'] },
    ],
  ])('%j', (text, expected) => {
    expect(spot(text, 'script')).toMatchObject(expected);
  });
});

describe('completionSpot: the collection of the query at the cursor', () => {
  it.each<[string, string | undefined]>([
    ['db.orders.find({ |', 'orders'],
    ['db.system.views.find({ |', 'system.views'],
    ['db.getCollection("first names").find({ |', 'first names'],
    ['db["2023"].find({ a: |', '2023'],
    ['find({ |', undefined],
    ['db.orders.find({});\nfind({ |', undefined],
    ['db.orders.find({})\ndb.users.find({}).sort({ |', 'users'],
  ])('%j', (text, collection) => {
    const result = spot(text, 'script');
    expect(result.at === 'key' || result.at === 'value').toBe(true);
    expect('collection' in result ? result.collection : undefined).toBe(collection);
  });
});
