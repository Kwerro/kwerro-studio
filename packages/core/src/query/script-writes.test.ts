// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { BsonValue } from '../ejson/value';
import type { QueryErrorCode } from './errors';
import { parseQueryScripts, parseScriptStatement, type ScriptStatement } from './script';
import { isWriteOperation, SCRIPT_OPERATIONS, type ScriptOperation } from './script-methods';

/*
 * Write methods in Script mode: what each reads into, how deprecated
 * writes become the modern operation they run as, and what is refused.
 * Nothing here runs; main parses each statement again and previews it.
 */

function statement(text: string): ScriptStatement {
  const result = parseScriptStatement(text);
  if (!result.ok) throw new Error(`${result.error.code} at ${result.error.offset}`);
  return result.value;
}

function error(text: string): { code: QueryErrorCode; at: string } {
  const result = parseScriptStatement(text);
  if (result.ok) throw new Error('expected an error');
  const { offset, length } = result.error;
  return { code: result.error.code, at: text.slice(offset, offset + length) };
}

const names = (value: ScriptStatement) => ({
  args: Object.keys(value.args).sort(),
  options: Object.keys(value.options).sort(),
});

const field = (value: BsonValue | undefined, key: string): BsonValue | undefined =>
  value?.type === 'document' ? value.fields.find(([name]) => name === key)?.[1] : undefined;

describe('write methods', () => {
  it.each<[string, string, string[], string[]]>([
    ['db.users.insertOne({ a: 1 })', 'insertOne', ['document'], []],
    [
      'db.users.insertMany([{ a: 1 }, { a: 2 }], { ordered: false })',
      'insertMany',
      ['documents'],
      ['ordered'],
    ],
    [
      'db.users.updateOne({ a: 1 }, { $set: { b: 2 } }, { upsert: true })',
      'updateOne',
      ['filter', 'update'],
      ['upsert'],
    ],
    [
      'db.users.updateMany({}, [{ $set: { b: "$a" } }], { arrayFilters: [{ "x.y": 1 }] })',
      'updateMany',
      ['filter', 'update'],
      ['arrayFilters'],
    ],
    ['db.users.replaceOne({ _id: 1 }, { a: 2 })', 'replaceOne', ['filter', 'replacement'], []],
    ['db.users.deleteOne({ a: 1 }, { hint: "a_1" })', 'deleteOne', ['filter'], ['hint']],
    ['db.users.deleteMany({})', 'deleteMany', ['filter'], []],
    [
      'db.users.findOneAndUpdate({ a: 1 }, { $inc: { n: 1 } }, { returnDocument: "after", sort: { n: -1 } })',
      'findOneAndUpdate',
      ['filter', 'update'],
      ['returnDocument', 'sort'],
    ],
    [
      'db.users.findOneAndReplace({ a: 1 }, { a: 2 }, { returnNewDocument: true })',
      'findOneAndReplace',
      ['filter', 'replacement'],
      ['returnNewDocument'],
    ],
    [
      'db.users.findOneAndDelete({ a: 1 }, { projection: { a: 1 } })',
      'findOneAndDelete',
      ['filter'],
      ['projection'],
    ],
    [
      'db.users.bulkWrite([{ insertOne: { document: { a: 1 } } }, { updateMany: { filter: {}, update: { $set: { b: 1 } }, upsert: false } }, { deleteOne: { filter: { a: 2 } } }], { ordered: false })',
      'bulkWrite',
      ['operations'],
      ['ordered'],
    ],
    [
      'db.users.createIndex({ email: 1 }, { unique: true, name: "email" })',
      'createIndex',
      ['keys'],
      ['name', 'unique'],
    ],
    ['db.users.createIndexes([{ a: 1 }, { b: -1 }])', 'createIndexes', ['keys'], []],
    ['db.users.dropIndex("email")', 'dropIndex', ['index'], []],
    ['db.users.dropIndex({ email: 1 })', 'dropIndex', ['index'], []],
    ['db.users.dropIndexes()', 'dropIndexes', [], []],
    ['db.users.dropIndexes(["a_1", "b_-1"])', 'dropIndexes', ['indexes'], []],
    ['db.users.hideIndex("a_1")', 'hideIndex', ['index'], []],
    ['db.users.unhideIndex({ a: 1 })', 'unhideIndex', ['index'], []],
    [
      'db.users.createSearchIndex("default", { mappings: { dynamic: true } })',
      'createSearchIndex',
      ['definition', 'name'],
      [],
    ],
    [
      'db.users.updateSearchIndex("default", { mappings: { dynamic: false } })',
      'updateSearchIndex',
      ['definition', 'name'],
      [],
    ],
    ['db.users.dropSearchIndex("default")', 'dropSearchIndex', ['name'], []],
    [
      'db.users.renameCollection("people", true)',
      'renameCollection',
      ['dropTarget', 'newName'],
      [],
    ],
    ['db.users.validate(true)', 'validate', [], ['full']],
    [
      'db.users.validate({ full: true, checkBSONConformance: true })',
      'validate',
      [],
      ['checkBSONConformance', 'full'],
    ],
    ['db.users.drop()', 'drop', [], []],
    [
      'db.createCollection("logs", { capped: true, size: 1048576, validator: { $jsonSchema: {} }, validationLevel: "moderate" })',
      'db.createCollection',
      ['name'],
      ['capped', 'size', 'validationLevel', 'validator'],
    ],
    [
      'db.createCollection("weather", { timeseries: { timeField: "at", metaField: "sensor" }, expireAfterSeconds: 86400 })',
      'db.createCollection',
      ['name'],
      ['expireAfterSeconds', 'timeseries'],
    ],
    [
      'db.createView("active", "users", [{ $match: { active: true } }])',
      'db.createView',
      ['name', 'pipeline', 'source'],
      [],
    ],
    ['db.setProfilingLevel(1, 50)', 'db.setProfilingLevel', ['level'], ['slowms']],
    ['db.setProfilingLevel(0)', 'db.setProfilingLevel', ['level'], []],
    ['db.killOp(12345)', 'db.killOp', ['opid'], []],
    ['db.killOp("shard01:12345")', 'db.killOp', ['opid'], []],
    [
      'db.dropDatabase({ writeConcern: { w: "majority" } })',
      'db.dropDatabase',
      [],
      ['writeConcern'],
    ],
  ])('%s', (text, operation, args, options) => {
    const read = statement(text);
    expect(read.operation).toBe(operation);
    expect(isWriteOperation(read.operation)).toBe(true);
    expect(names(read)).toEqual({ args: args.sort(), options: options.sort() });
    expect(read.hints).toEqual([]);
  });

  it('marks every write in the table as a write, and no read', () => {
    const writes = (Object.keys(SCRIPT_OPERATIONS) as ScriptOperation[]).filter(isWriteOperation);
    expect(writes).toContain('insertOne');
    expect(writes).toContain('db.dropDatabase');
    for (const read of ['find', 'aggregate', 'watch', 'db.runCommand', 'getIndexes'] as const) {
      expect(isWriteOperation(read)).toBe(false);
    }
  });

  it('keeps writes out of chains', () => {
    expect(error('db.users.insertOne({}).pretty()')).toEqual({ code: 'notInChain', at: 'pretty' });
    expect(error('db.users.explain().deleteMany({})')).toMatchObject({ code: 'notInChain' });
  });
});

describe('deprecated writes run as their modern operation, with a hint', () => {
  it.each<[string, string, string]>([
    ['db.users.insert({ a: 1 })', 'insertOne', 'insertOne'],
    ['db.users.insert([{ a: 1 }, { a: 2 }], { ordered: false })', 'insertMany', 'insertMany'],
    ['db.users.update({ a: 1 }, { $set: { b: 1 } })', 'updateOne', 'updateOne'],
    ['db.users.update({}, { $set: { b: 1 } }, { multi: true })', 'updateMany', 'updateMany'],
    ['db.users.update({}, [{ $set: { b: 1 } }], { upsert: true })', 'updateOne', 'updateOne'],
    ['db.users.update({ _id: 1 }, { a: 2 })', 'replaceOne', 'replaceOne'],
    ['db.users.remove({ a: 1 })', 'deleteMany', 'deleteMany'],
    ['db.users.remove({ a: 1 }, true)', 'deleteOne', 'deleteOne'],
    ['db.users.remove({ a: 1 }, { justOne: true })', 'deleteOne', 'deleteOne'],
    ['db.users.save({ a: 1 })', 'insertOne', 'insertOne'],
    ['db.users.save({ _id: 7, a: 1 })', 'replaceOne', 'replaceOne'],
    [
      'db.users.findAndModify({ query: { a: 1 }, update: { $inc: { n: 1 } }, new: true })',
      'findOneAndUpdate',
      'findOneAndUpdate',
    ],
    [
      'db.users.findAndModify({ query: { a: 1 }, update: { a: 2 } })',
      'findOneAndReplace',
      'findOneAndReplace',
    ],
    [
      'db.users.findAndModify({ query: { a: 1 }, remove: true })',
      'findOneAndDelete',
      'findOneAndDelete',
    ],
  ])('%s', (text, operation, runsAs) => {
    const read = statement(text);
    expect(read.operation).toBe(operation);
    expect(read.hints).toEqual([
      expect.objectContaining({ code: 'writeIsDeprecated', runsAs }) as unknown,
    ]);
  });

  it('moves arguments and options to where the modern operation keeps them', () => {
    const many = statement(
      'db.users.update({}, { $set: { b: 1 } }, { multi: true, upsert: true })',
    );
    expect(names(many)).toEqual({ args: ['filter', 'update'], options: ['upsert'] });

    const replace = statement('db.users.update({ _id: 1 }, { a: 2 })');
    expect(names(replace)).toEqual({ args: ['filter', 'replacement'], options: [] });

    const one = statement(
      'db.users.remove({ a: 1 }, { justOne: true, collation: { locale: "fr" } })',
    );
    expect(names(one)).toEqual({ args: ['filter'], options: ['collation'] });

    const insert = statement('db.users.insert({ a: 1 }, { ordered: true })');
    expect(names(insert)).toEqual({ args: ['document'], options: [] });

    // save with an _id replaces that document, inserting it when there is none.
    const saved = statement('db.users.save({ _id: 7, a: 1 })');
    expect(names(saved)).toEqual({ args: ['filter', 'replacement'], options: ['upsert'] });
    expect(field(saved.args.filter?.value, '_id')).toEqual({ type: 'int32', value: '7' });
    expect(saved.options['upsert']?.value).toEqual({ type: 'boolean', value: true });

    const modified = statement(
      'db.users.findAndModify({ query: { a: 1 }, sort: { n: 1 }, update: { $inc: { n: 1 } }, new: true, fields: { a: 1 }, upsert: true })',
    );
    expect(names(modified)).toEqual({
      args: ['filter', 'update'],
      options: ['projection', 'returnDocument', 'sort', 'upsert'],
    });
    expect(modified.options['returnDocument']?.value).toEqual({ type: 'string', value: 'after' });

    const noQuery = statement('db.users.findAndModify({ remove: true })');
    expect(noQuery.args.filter?.value).toEqual({ type: 'document', fields: [] });
  });

  it('refuses deprecated forms that do not say what to do', () => {
    expect(error('db.users.update({}, { a: 1 }, { multi: true })')).toEqual({
      code: 'expectedUpdate',
      at: '{ a: 1 }',
    });
    expect(error('db.users.findAndModify({ query: { a: 1 } })')).toMatchObject({
      code: 'invalidArguments',
    });
    expect(error('db.users.findAndModify({ remove: true, update: { $set: { a: 1 } } })')).toEqual({
      code: 'invalidOption',
      at: '{ $set: { a: 1 } }',
    });
    expect(error('db.users.findAndModify({ remove: true, upsert: true })')).toEqual({
      code: 'invalidOption',
      at: 'true',
    });
  });

  it('shows the hint as a deprecated mark in scripts too', () => {
    const { statements } = parseQueryScripts('db.users.insert({ a: 1 })\ndb.users.remove({})');
    expect(statements.map((read) => read.hints[0]?.runsAs)).toEqual(['insertOne', 'deleteMany']);
  });
});

describe('write arguments are checked before anything runs', () => {
  it.each<[string, QueryErrorCode, string]>([
    ['db.users.insertOne([{ a: 1 }])', 'expectedDocument', '[{ a: 1 }]'],
    ['db.users.insertMany({ a: 1 })', 'expectedArray', '{ a: 1 }'],
    ['db.users.insertMany([1, 2])', 'expectedArray', '[1, 2]'],
    ['db.users.updateOne({}, { b: 1 })', 'expectedUpdate', '{ b: 1 }'],
    ['db.users.updateMany({}, {})', 'expectedUpdate', '{}'],
    ['db.users.updateMany({}, [])', 'expectedUpdate', '[]'],
    [
      'db.users.updateOne({}, { $set: { a: 1 }, b: 2 })',
      'expectedUpdate',
      '{ $set: { a: 1 }, b: 2 }',
    ],
    ['db.users.replaceOne({}, { $set: { a: 1 } })', 'expectedReplacement', '{ $set: { a: 1 } }'],
    [
      'db.users.findOneAndReplace({}, { $set: { a: 1 } })',
      'expectedReplacement',
      '{ $set: { a: 1 } }',
    ],
    ['db.users.bulkWrite([])', 'invalidBulkOperation', '[]'],
    [
      'db.users.bulkWrite([{ insertOne: { a: 1 } }])',
      'invalidBulkOperation',
      '[{ insertOne: { a: 1 } }]',
    ],
    [
      'db.users.bulkWrite([{ updateOne: { filter: {}, update: { b: 1 } } }])',
      'invalidBulkOperation',
      '[{ updateOne: { filter: {}, update: { b: 1 } } }]',
    ],
    [
      'db.users.bulkWrite([{ dropCollection: {} }])',
      'invalidBulkOperation',
      '[{ dropCollection: {} }]',
    ],
    ['db.users.updateOne({ a: 1 })', 'invalidArguments', 'updateOne({ a: 1 })'],
    ['db.users.deleteMany()', 'invalidArguments', 'deleteMany()'],
    ['db.users.insertOne({}, { upsert: true })', 'invalidOption', 'upsert'],
    ['db.users.deleteOne({}, { multi: true })', 'invalidOption', 'multi'],
    [
      'db.users.updateOne({}, { $set: { a: 1 } }, { writeConcern: { w: 1, fsync: true } })',
      'invalidOptionValue',
      '{ w: 1, fsync: true }',
    ],
    ['db.users.dropIndexes([])', 'invalidArguments', '[]'],
    ['db.setProfilingLevel(3)', 'invalidArguments', '3'],
    ['db.killOp("12345")', 'invalidArguments', '"12345"'],
    ['db.createCollection("x", { validationLevel: "lax" })', 'invalidOptionValue', '"lax"'],
    ['db.createCollection("x", { viewOn: "y" })', 'invalidOption', 'viewOn'],
    ['db.users.validate({ repair: true })', 'invalidOption', 'repair'],
    ['db.createView("v", "users")', 'invalidArguments', 'createView("v", "users")'],
  ])('%s', (text, code, at) => {
    expect(error(text)).toEqual({ code, at });
  });

  it('still leaves user and role management to the Shell', () => {
    expect(error('db.createUser({ user: "ann", pwd: "x", roles: [] })')).toMatchObject({
      code: 'leftToShell',
    });
    expect(error('db.dropUser("ann")')).toMatchObject({ code: 'leftToShell' });
  });
});
