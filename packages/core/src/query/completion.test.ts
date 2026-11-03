// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  completionSpot,
  hoverTarget,
  scriptCallAt,
  signatureParameters,
  type QueryPart,
} from './completion';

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

const COLLECTION_METHODS = expect.arrayContaining([
  'find',
  'findOne',
  'countDocuments',
  'distinct',
  'aggregate',
  'watch',
  'getIndexes',
  'stats',
  'explain',
]) as unknown;
const FIND_CHAIN = ['sort', 'projection', 'skip', 'limit', 'hint', 'collation', 'comment'];

describe('completionSpot in a script', () => {
  it.each<[string, object]>([
    ['|', { at: 'statement', prefix: '' }],
    ['d|', { at: 'statement', prefix: 'd' }],
    ['db.|', { at: 'collection', prefix: '', from: 3 }],
    ['db.us|', { at: 'collection', prefix: 'us', from: 3 }],
    ['db.users.|', { at: 'method', scope: 'collection', methods: COLLECTION_METHODS, prefix: '' }],
    ['db.users.fi|', { at: 'method', scope: 'collection', prefix: 'fi', from: 9 }],
    ['db.system.views.|', { at: 'method', scope: 'collection', methods: COLLECTION_METHODS }],
    ['db.getCollection("a b").|', { at: 'method', scope: 'collection' }],
    ['db["a b"].|', { at: 'method', scope: 'collection' }],
    [
      'db.users.find({}).|',
      { at: 'method', scope: 'chain', methods: expect.arrayContaining(FIND_CHAIN) as unknown },
    ],
    ['db.users.find({})\n  .li|', { at: 'method', scope: 'chain', prefix: 'li' }],
    ['find({}).|', { at: 'method', scope: 'chain' }],
    ['db.users.find({})\n|', { at: 'statement', prefix: '' }],
    ['db.users.find({ na|', { at: 'key', part: 'filter', scope: 'top', prefix: 'na' }],
    ['db.users.find({}, { na|', { at: 'key', part: 'projection', prefix: 'na' }],
    ['find({}).sort({ age: |', { at: 'value', part: 'sort', key: 'age' }],
    ['db.users.find({}).hint({ a|', { at: 'key', part: 'sort', prefix: 'a' }],
    ['db.users.find({ at: ISODate(|', { at: 'none' }],
    ['db.users.countDocuments({ a|', { at: 'key', part: 'filter', prefix: 'a' }],
    ['db.users.distinct("a", { b|', { at: 'key', part: 'filter', prefix: 'b' }],
    ['db.users.distinct(|', { at: 'fieldName', quoted: false, prefix: '' }],
    ['db.users.distinct("na|', { at: 'fieldName', quoted: true, prefix: 'na' }],
    ['db.users.findOne({}).|', { at: 'none' }],
    ['db.users.find().count().|', { at: 'none' }],
  ])('%j', (text, expected) => {
    expect(spot(text, 'script')).toMatchObject(expected);
  });

  it('offers the methods of the database after db., beside collections', () => {
    const result = spot('db.|', 'script');
    expect(result.at === 'collection' && result.methods).toEqual(
      expect.arrayContaining(['getCollectionNames', 'runCommand', 'aggregate', 'watch', 'getUser']),
    );
    expect(result.at === 'collection' && result.methods).not.toContain('getSiblingDB');
  });

  it('offers each operation its own chain, leaving out methods already used', () => {
    const chain = (text: string) => {
      const result = spot(text, 'script');
      return result.at === 'method' ? result.methods : [];
    };
    expect(chain('db.users.find({}).sort({ a: 1 }).|')).not.toContain('sort');
    expect(chain('db.users.find({}).sort({ a: 1 }).|')).toContain('limit');
    expect(chain('db.users.aggregate([]).|')).toEqual(['pretty', 'toArray', 'itcount', 'explain']);
    expect(chain('db.aggregate([]).|')).toEqual(['pretty', 'toArray', 'itcount']);
    expect(chain('db.users.explain().find({}).|')).not.toContain('explain');
    expect(chain('db.users.explain("executionStats").|')).toEqual([
      'find',
      'count',
      'distinct',
      'aggregate',
    ]);
    expect(spot('db.users.explain().|', 'script')).toMatchObject({ scope: 'explain' });
    expect(chain('db.users.find({});\ndb.users.find({}).|')).toContain('sort');
  });

  it('offers option names in an options document, without those written', () => {
    const result = spot('db.users.find({}, {}, { maxTimeMS: 5, |', 'script');
    expect(result.at).toBe('option');
    const names = result.at === 'option' ? result.options.map((option) => option.name) : [];
    expect(names).toEqual(expect.arrayContaining(['hint', 'collation', 'readPreference']));
    expect(names).not.toContain('maxTimeMS');
    expect(spot('db.users.aggregate([], { "allow|', 'script')).toMatchObject({
      at: 'option',
      quoted: true,
      prefix: 'allow',
    });
    expect(spot('db.users.watch([], { full|', 'script')).toMatchObject({ at: 'option' });
    expect(spot('db.getUsers({ |', 'script')).toMatchObject({ at: 'option' });
    const users = spot('db.getUsers({ |', 'script');
    expect(users.at === 'option' && users.options.map((option) => option.name)).not.toContain(
      'showCredentials',
    );
  });

  it('completes documents inside options by their kind', () => {
    expect(spot('db.users.find({}, {}, { sort: { a|', 'script')).toMatchObject({
      at: 'key',
      part: 'sort',
    });
    expect(spot('db.users.find({}, {}, { projection: { a|', 'script')).toMatchObject({
      at: 'key',
      part: 'projection',
    });
    expect(spot('db.users.find({}, {}, { collation: { |', 'script')).toEqual({ at: 'none' });
  });

  it('offers fixed values: read preferences, verbosities, levels, true and false', () => {
    const choices = (text: string) => {
      const result = spot(text, 'script');
      return result.at === 'choice' ? result.choices.map((choice) => choice.value) : [];
    };
    expect(choices('db.users.find().readPref(|')).toContain('secondaryPreferred');
    expect(choices('db.users.find().explain("|')).toEqual([
      'queryPlanner',
      'executionStats',
      'allPlansExecution',
    ]);
    expect(choices('db.users.explain(|')).toContain('executionStats');
    expect(choices('db.users.find().readConcern(|')).toContain('majority');
    expect(choices('db.users.find().returnKey(|')).toEqual(['true', 'false']);
    expect(choices('db.users.find({}, {}, { readPreference: |')).toContain('nearest');
    expect(choices('db.users.find({}, {}, { allowDiskUse: |')).toEqual(['true', 'false']);
    expect(choices('db.users.watch([], { fullDocument: "|')).toContain('updateLookup');
    expect(choices('db.currentOp(|')).toEqual(['true', 'false']);
    // Only text choices inside quotes.
    expect(choices('db.users.find().returnKey("|')).toEqual([]);
    expect(spot('db.users.find().limit(|', 'script')).toEqual({ at: 'none' });
  });

  it('hands a pipeline argument to the pipeline completer, from its bracket', () => {
    expect(spot('db.users.aggregate([{ $ma|', 'script')).toEqual({
      at: 'pipeline',
      start: 19,
      collection: 'users',
    });
    expect(spot('db.watch([{ |', 'script')).toEqual({ at: 'pipeline', start: 9 });
    expect(spot('db.users.aggregate([], { |', 'script')).toMatchObject({ at: 'option' });
  });
});

describe('completionSpot in the arguments of writes', () => {
  it.each<[string, object]>([
    ['db.users.updateMany({ a|', { at: 'key', part: 'filter', prefix: 'a' }],
    ['db.users.updateOne({}, { $s|', { at: 'key', part: 'update', scope: 'top', prefix: '$s' }],
    [
      'db.users.updateOne({}, { $set: { na|',
      { at: 'key', part: 'update', scope: 'operators', prefix: 'na' },
    ],
    ['db.users.updateOne({}, { $set: { name: |', { at: 'value', part: 'update', key: 'name' }],
    ['db.users.updateOne({}, [{ $s|', { at: 'pipeline', start: 23 }],
    ['db.users.findOneAndUpdate({}, { $i|', { at: 'key', part: 'update', scope: 'top' }],
    ['db.users.update({}, { $s|', { at: 'key', part: 'update', scope: 'top' }],
    ['db.users.createIndex({ na|', { at: 'key', part: 'sort', prefix: 'na' }],
    ['db.users.createIndex({ name: |', { at: 'value', part: 'sort' }],
    ['db.users.createIndexes([{ a: 1 }, { b|', { at: 'key', part: 'sort', prefix: 'b' }],
    [
      'db.users.createIndex({ a: 1 }, { partialFilterExpression: { x|',
      { at: 'key', part: 'filter', prefix: 'x' },
    ],
    ['db.createCollection("x", { validator: { $j|', { at: 'key', part: 'filter' }],
    ['db.users.findAndModify({ query: { a|', { at: 'key', part: 'filter' }],
    ['db.users.findAndModify({ update: { $|', { at: 'key', part: 'update', scope: 'top' }],
    ['db.users.findAndModify({ fields: { a|', { at: 'key', part: 'projection' }],
    ['db.users.deleteMany({}, { hint: { a|', { at: 'key', part: 'sort' }],
    ['db.users.bulkWrite([{ updateOne: { filter: { a|', { at: 'key', part: 'filter' }],
    [
      'db.users.bulkWrite([{ updateOne: { filter: {}, update: { $|',
      { at: 'key', part: 'update', scope: 'top' },
    ],
    ['db.users.bulkWrite([{ updateMany: { filter: {}, update: [{ |', { at: 'pipeline' }],
  ])('%j', (text, expected) => {
    expect(spot(text, 'script')).toMatchObject(expected);
  });

  it('offers a bulkWrite’s operations, then each one’s fields', () => {
    const names = (text: string) => {
      const result = spot(text, 'script');
      return result.at === 'option' ? result.options.map((option) => option.name) : [];
    };
    expect(names('db.users.bulkWrite([{ |')).toEqual([
      'insertOne',
      'updateOne',
      'updateMany',
      'replaceOne',
      'deleteOne',
      'deleteMany',
    ]);
    expect(names('db.users.bulkWrite([{ insertOne: { document: {} } }, { |')).toContain(
      'deleteOne',
    );
    expect(names('db.users.bulkWrite([{ updateOne: { |')).toEqual(
      expect.arrayContaining(['filter', 'update', 'upsert', 'arrayFilters', 'sort']),
    );
    expect(names('db.users.bulkWrite([{ deleteMany: { filter: {}, |')).toEqual([
      'collation',
      'hint',
    ]);
  });
});

describe('scriptCallAt', () => {
  const call = (textWithCursor: string) => {
    const offset = textWithCursor.indexOf('|');
    return scriptCallAt(textWithCursor.replace('|', ''), offset);
  };

  it('finds the method call around the cursor, and which argument it is in', () => {
    expect(call('db.users.find(|')).toMatchObject({
      method: { scope: 'operation', name: 'find' },
      signature: 'find(filter?, projection?, options?)',
      argument: 0,
    });
    expect(call('db.users.find({ a: { $gt: 1 } }, { b: 1 }, { |')).toMatchObject({ argument: 2 });
    expect(call('db.users.find({}).readPref("secondary", |')).toMatchObject({
      method: { scope: 'chain', name: 'readPref' },
      argument: 1,
    });
    expect(call('db.getUser(|')).toMatchObject({
      method: { scope: 'operation', name: 'db.getUser' },
    });
    expect(call('db.users.explain().count(|')).toMatchObject({
      method: { scope: 'operation', name: 'count' },
    });
    expect(call('db.users.find().count(|')).toMatchObject({
      method: { scope: 'chain', name: 'count' },
    });
    expect(call('db.users.find(|)')?.parameters).toHaveLength(3);
    expect(call('db.users.find({}) |')).toBeUndefined();
    expect(call('db.users.frobnicate(|')).toBeUndefined();
  });

  it('reads parameters out of a signature', () => {
    const signature = 'readPref(mode, tagSets?)';
    expect(
      signatureParameters(signature).map(([start, end]) => signature.slice(start, end)),
    ).toEqual(['mode', 'tagSets?']);
    expect(signatureParameters('size()')).toEqual([]);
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

describe('hoverTarget', () => {
  const target = (textWithCursor: string, kind: QueryPart | 'script' = 'script') => {
    const offset = textWithCursor.indexOf('|');
    return hoverTarget(textWithCursor.replace('|', ''), offset, kind);
  };

  it('names the method, chain method, option or operator under the cursor', () => {
    expect(target('db.users.fi|nd({})')).toEqual({
      from: 9,
      to: 13,
      at: 'operation',
      operation: 'find',
    });
    expect(target('db.getU|ser("ann")')).toMatchObject({
      at: 'operation',
      operation: 'db.getUser',
    });
    expect(target('db.users.find({}).so|rt({ a: 1 })')).toMatchObject({
      at: 'chain',
      method: 'sort',
    });
    expect(target('db.users.find().co|unt()')).toMatchObject({ at: 'chain', method: 'count' });
    expect(target('db.users.co|unt()')).toMatchObject({ at: 'operation', operation: 'count' });
    expect(target('db.users.expl|ain().find()')).toMatchObject({ at: 'chain', method: 'explain' });
    expect(target('db.users.explain().dis|tinct("a")')).toMatchObject({
      at: 'operation',
      operation: 'distinct',
    });
    expect(target('db.users.find({}, {}, { maxT|imeMS: 5 })')).toEqual({
      from: 24,
      to: 33,
      at: 'option',
      name: 'maxTimeMS',
      kind: 'count',
    });
    expect(target('db.users.find({ a: { $g|t: 1 } })')).toMatchObject({
      at: 'operator',
      name: '$gt',
    });
    expect(target('{ a: { $i|n: [1] } }', 'filter')).toMatchObject({ at: 'operator', name: '$in' });
    expect(target('db.users.updateOne({}, { $in|c: { n: 1 } })')).toMatchObject({
      at: 'operator',
      name: '$inc',
    });
  });

  it('names nothing for collections, fields, values and unknown names', () => {
    expect(target('db.us|ers.find()')).toBeUndefined();
    expect(target('db.users.find({ na|me: 1 })')).toBeUndefined();
    expect(target('db.users.find({ name: tr|ue })')).toBeUndefined();
    expect(target('db.users.frob|nicate()')).toBeUndefined();
    expect(target('db.users.find({}, {}, { nonsen|se: 1 })')).toBeUndefined();
    expect(target('db.users.find() |')).toBeUndefined();
  });
});
