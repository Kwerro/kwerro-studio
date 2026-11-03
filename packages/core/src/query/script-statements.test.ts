// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { QueryErrorCode } from './errors';
import {
  fitsKind,
  isPlainFind,
  parseQueryScripts,
  parseScriptStatement,
  withScriptSort,
  type ScriptStatement,
} from './script';
import { SCRIPT_OPERATIONS } from './script-methods';

function statement(text: string): ScriptStatement {
  const result = parseScriptStatement(text);
  if (!result.ok) throw new Error(`${result.error.code} at ${result.error.offset}`);
  return result.value;
}

/** The text of each option, by name. */
function options(value: ScriptStatement): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value.options).map(([name, option]) => [name, option?.text ?? '']),
  );
}

describe('parseScriptStatement: operations', () => {
  it.each<[string, string, string | undefined]>([
    ['db.users.find({})', 'find', 'users'],
    ['find()', 'find', undefined],
    ['db.users.findOne({ a: 1 })', 'findOne', 'users'],
    ['db.users.countDocuments()', 'countDocuments', 'users'],
    ['countDocuments({ a: 1 })', 'countDocuments', undefined],
    ['db.users.estimatedDocumentCount()', 'estimatedDocumentCount', 'users'],
    ['db.users.distinct("city")', 'distinct', 'users'],
    ['db.users.count({})', 'count', 'users'],
    ['db.users.aggregate([{ $match: {} }])', 'aggregate', 'users'],
    ['db.users.watch()', 'watch', 'users'],
    ['db.users.getIndexes()', 'getIndexes', 'users'],
    ['db.users.stats()', 'stats', 'users'],
    ['db.getCollection("a b").totalSize()', 'totalSize', 'a b'],
    ['db["2023"].isCapped()', 'isCapped', '2023'],
    ['db.system.views.getIndexKeys()', 'getIndexKeys', 'system.views'],
    ['db.users.getSearchIndexes("default")', 'getSearchIndexes', 'users'],
    ['db.stats()', 'db.stats', undefined],
    ['db.version()', 'db.version', undefined],
    ['db.getCollectionNames()', 'db.getCollectionNames', undefined],
    ['db.aggregate([{ $documents: [{ a: 1 }] }])', 'db.aggregate', undefined],
    ['db.watch([], { fullDocument: "updateLookup" })', 'db.watch', undefined],
    ['db.runCommand({ ping: 1 })', 'db.runCommand', undefined],
    ['db.adminCommand("buildInfo")', 'db.adminCommand', undefined],
    ['db.getUser("ann")', 'db.getUser', undefined],
    ['db.currentOp(true)', 'db.currentOp', undefined],
    // A collection may share a method's name.
    ['db.stats.find()', 'find', 'stats'],
    ['db.version.stats()', 'stats', 'version'],
  ])('reads %s as %s', (text, operation, collection) => {
    const value = statement(text);
    expect(value.operation).toBe(operation);
    expect(value.collection?.name).toBe(collection);
    expect(text.slice(value.method.start, value.method.end)).toBe(
      SCRIPT_OPERATIONS[value.operation].method,
    );
  });

  it('keeps arguments with their text and place', () => {
    const text = 'db.users.distinct( "address.city" , { active: true } )';
    const value = statement(text);
    expect(value.args.field?.value).toEqual({ type: 'string', value: 'address.city' });
    expect(value.args.filter?.text).toBe('{ active: true }');
    const filter = value.args.filter;
    expect(text.slice(filter?.start, filter?.end)).toBe('{ active: true }');
  });

  it('reads a pipeline stage by stage', () => {
    const value = statement('db.users.aggregate([{ $match: { a: 1 } }, { $count: "n" }])');
    expect(value.args.pipeline?.value).toMatchObject({ type: 'array', items: [{}, {}] });
    expect(value.args.pipeline?.text).toBe('[{ $match: { a: 1 } }, { $count: "n" }]');
  });
});

describe('parseScriptStatement: options', () => {
  it('folds find’s options document and its chain into one set of options', () => {
    const value = statement(
      'db.users.find({ a: 1 }, { a: 1 }, { hint: "a_1", comment: "mine" }).collation({ locale: "fr" }).limit(5)',
    );
    expect(options(value)).toEqual({
      projection: '{ a: 1 }',
      hint: '"a_1"',
      comment: '"mine"',
      collation: '{ locale: "fr" }',
      limit: '5',
    });
    expect(value.query).toMatchObject({ filter: '{ a: 1 }', projection: '{ a: 1 }', limit: 5 });
    expect(isPlainFind(value)).toBe(false);
  });

  it('takes sort, skip and limit from find’s options too', () => {
    const value = statement('db.users.find({}, {}, { sort: { a: -1 }, skip: 2, limit: 3 })');
    expect(value.query).toMatchObject({ sort: '{ a: -1 }', skip: 2, limit: 3 });
    expect(isPlainFind(value)).toBe(true);
  });

  it('reads every cursor method of a find chain', () => {
    const value = statement(
      [
        'db.users.find()',
        '.hint({ a: 1 }).comment(7).maxTimeMS(100).min({ a: 1 }).max({ a: 9 })',
        '.returnKey().showRecordId(false).allowDiskUse().batchSize(10)',
        '.readPref("secondary", [{ dc: "east" }]).readConcern("majority")',
        '.noCursorTimeout().tailable().pretty()',
      ].join(''),
    );
    expect(options(value)).toEqual({
      hint: '{ a: 1 }',
      comment: '7',
      maxTimeMS: '100',
      min: '{ a: 1 }',
      max: '{ a: 9 }',
      returnKey: '',
      showRecordId: 'false',
      allowDiskUse: '',
      batchSize: '10',
      readPreference: '"secondary"',
      readPreferenceTags: '[{ dc: "east" }]',
      readConcern: '"majority"',
      noCursorTimeout: '',
      tailable: '',
    });
    expect(value.options['returnKey']?.value).toEqual({ type: 'boolean', value: true });
    expect(value.hints.map((hint) => hint.code)).toEqual(['noEffect', 'noEffect', 'noEffect']);
  });

  it('takes a plain value for an option where the shell does', () => {
    expect(options(statement('db.users.stats(1024)'))).toEqual({ scale: '1024' });
    expect(options(statement('db.stats({ scale: 1024, freeStorage: true })'))).toEqual({
      scale: '1024',
      freeStorage: 'true',
    });
  });

  it('reads a level as text or as a document', () => {
    for (const text of [
      'db.users.countDocuments({}, { readConcern: "local" })',
      'db.users.countDocuments({}, { readConcern: { level: "local" } })',
    ]) {
      expect(parseScriptStatement(text).ok).toBe(true);
    }
  });
});

describe('parseScriptStatement: chain endings and explain', () => {
  it.each<[string, string | undefined]>([
    ['db.users.find().count()', 'count'],
    ['db.users.find().count(true)', 'size'],
    ['db.users.find().limit(5).size()', 'size'],
    ['db.users.find().itcount()', 'itcount'],
    ['db.users.find().toArray()', undefined],
    ['db.users.aggregate([]).itcount()', 'itcount'],
  ])('%s ends as %s', (text, ending) => {
    expect(statement(text).ending).toBe(ending);
  });

  it('marks the deprecated counts', () => {
    const text = 'db.users.count({})';
    const [hint] = statement(text).hints;
    expect(hint?.code).toBe('countIsDeprecated');
    expect(text.slice(hint?.offset, (hint?.offset ?? 0) + (hint?.length ?? 0))).toBe('count');
    expect(statement('db.users.find().count()').hints.map((h) => h.code)).toEqual([
      'countIsDeprecated',
    ]);
  });

  it.each<[string, string]>([
    ['db.users.find().explain()', 'queryPlanner'],
    ['db.users.find().explain("executionStats")', 'executionStats'],
    ['db.users.find().explain(true)', 'allPlansExecution'],
    ['db.users.aggregate([]).explain("allPlansExecution")', 'allPlansExecution'],
    ['db.users.explain().find({ a: 1 }).sort({ a: 1 })', 'queryPlanner'],
    ['db.users.explain("executionStats").count({ a: 1 })', 'executionStats'],
    ['db.users.explain(false).distinct("a")', 'queryPlanner'],
    ['db.users.explain().aggregate([])', 'queryPlanner'],
  ])('%s explains with %s', (text, verbosity) => {
    expect(statement(text).explain).toBe(verbosity);
  });

  it('keeps the explained method’s own arguments', () => {
    const value = statement('db.users.explain("executionStats").find({ a: 1 }).limit(2)');
    expect(value.operation).toBe('find');
    expect(value.query).toMatchObject({ filter: '{ a: 1 }', limit: 2 });
    expect(isPlainFind(value)).toBe(false);
  });
});

describe('parseScriptStatement: errors', () => {
  it.each<[string, QueryErrorCode, string]>([
    // Where a method may appear.
    ['db.users.findOne().sort({ a: 1 })', 'notInChain', 'sort'],
    ['db.users.countDocuments().limit(1)', 'notInChain', 'limit'],
    ['db.users.aggregate([]).sort({ a: 1 })', 'notInChain', 'sort'],
    ['db.users.find().count().limit(1)', 'notInChain', 'limit'],
    ['db.users.find().explain().limit(1)', 'notInChain', 'limit'],
    ['db.aggregate([]).explain()', 'notInChain', 'explain'],
    ['db.users.explain().findOne()', 'notInChain', 'findOne'],
    ['db.users.explain().find().explain()', 'duplicateMethod', 'explain'],
    ['db.users.find().hint("a").hint("b")', 'duplicateMethod', 'hint'],
    ['db.users.find({}, {}, { limit: 1 }).limit(2)', 'duplicateMethod', 'limit'],
    [
      'db.users.find({}, {}, { readPreference: "nearest" }).readPref("primary")',
      'duplicateMethod',
      'readPref',
    ],
    // Methods left to the Shell or not yet in Script mode.
    ['rs.status()', 'leftToShell', 'rs'],
    ['sh.status()', 'leftToShell', 'sh'],
    ['use("other")', 'leftToShell', 'use'],
    ['db.getSiblingDB("admin").stats()', 'leftToShell', 'getSiblingDB'],
    ['db.createUser({ user: "a" })', 'leftToShell', 'createUser'],
    ['db.users.mapReduce("a", "b")', 'leftToShell', 'mapReduce'],
    ['db.users.find().map(f)', 'leftToShell', 'map'],
    ['db.users.reIndex()', 'unsupportedMethod', 'reIndex'],
    ['db.users.compact()', 'unsupportedMethod', 'compact'],
    ['db.repairDatabase()', 'unsupportedMethod', 'repairDatabase'],
    ['db.nothing()', 'unsupportedMethod', 'nothing'],
    // Arguments.
    ['db.users.distinct({ a: 1 })', 'expectedString', '{ a: 1 }'],
    ['db.users.distinct()', 'invalidArguments', 'distinct()'],
    ['db.users.aggregate({ $match: {} })', 'expectedArray', '{ $match: {} }'],
    ['db.users.aggregate([{ match: {} }])', 'notAStage', 'match'],
    ['db.users.aggregate([1])', 'notAStage', '1'],
    ['db.getUser({ user: "a" })', 'expectedString', '{ user: "a" }'],
    ['db.users.getIndexes(1)', 'invalidArguments', 'getIndexes(1)'],
    ['db.users.find().readPref("fastest")', 'invalidArguments', '"fastest"'],
    ['db.users.find().explain("verbose")', 'invalidArguments', '"verbose"'],
    ['db.users.find().maxTimeMS(-5)', 'invalidCount', '-5'],
    // Options.
    ['db.users.find({}, {}, { upsert: true })', 'invalidOption', 'upsert'],
    ['db.users.find({}, {}, { limit: "5" })', 'invalidOptionValue', '"5"'],
    ['db.users.find({}, {}, { sort: { a: 3 } })', 'invalidSortDirection', '3'],
    ['db.getUsers({ showCredentials: true })', 'invalidOption', 'showCredentials'],
    ['db.getUser("a", { showCredentials: true })', 'invalidOption', 'showCredentials'],
    [
      'db.users.countDocuments({}, { readConcern: { level: "eventual" } })',
      'invalidOptionValue',
      '{ level: "eventual" }',
    ],
    ['db.users.watch([], { fullDocument: "always" })', 'invalidOptionValue', '"always"'],
    ['db.users.stats("big")', 'expectedDocument', '"big"'],
  ])('refuses %s with %s at “%s”', (text, code, at) => {
    const result = parseScriptStatement(text);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(code);
    expect(text.slice(result.error.offset, result.error.offset + result.error.length)).toBe(at);
  });

  it('refuses empty text', () => {
    expect(parseScriptStatement('  // nothing\n')).toMatchObject({
      ok: false,
      error: { code: 'unexpectedEnd' },
    });
  });

  it('never evaluates anything', () => {
    const attempts = [
      'db.users.aggregate([{ $match: {} }]).forEach(function () { globalThis.__burrowlyMethods = 1 })',
      'db.runCommand(globalThis.__burrowlyMethods = 1)',
      'db.getSiblingDB("x").eval("globalThis.__burrowlyMethods = 1")',
      'db.users.find().map(x => globalThis.__burrowlyMethods = 1)',
    ];
    for (const text of attempts) expect(parseScriptStatement(text).ok).toBe(false);
    expect((globalThis as Record<string, unknown>)['__burrowlyMethods']).toBeUndefined();
  });
});

describe('parseQueryScripts with several methods', () => {
  it('reads statements of any method, resuming at the next one after an error', () => {
    const text = [
      'db.users.countDocuments({})',
      'db.users.distinct(1)',
      'db.stats()',
      'rs.status()',
      'estimatedDocumentCount()',
    ].join('\n');
    const { statements, errors } = parseQueryScripts(text);
    expect(statements.map((s) => s.operation)).toEqual([
      'countDocuments',
      'db.stats',
      'estimatedDocumentCount',
    ]);
    expect(errors.map((error) => error.code)).toEqual(['expectedString', 'leftToShell']);
  });
});

describe('withScriptSort', () => {
  it('leaves a sort written in find’s options as typed', () => {
    expect(withScriptSort('db.users.find({}, {}, { sort: { a: 1 } })', [['b', 1]])).toBeUndefined();
  });

  it('still rewrites a chain with other cursor methods', () => {
    expect(withScriptSort('db.users.find().hint("a_1").sort({ a: 1 })', [['b', -1]])).toBe(
      'db.users.find().hint("a_1").sort({ b: -1 })',
    );
  });
});

describe('fitsKind', () => {
  it('reads counts as whole numbers of 0 or more', () => {
    expect(fitsKind('count', { type: 'int32', value: '5' })).toBe(true);
    expect(fitsKind('count', { type: 'double', value: '5.0' })).toBe(true);
    expect(fitsKind('count', { type: 'double', value: '-0.0' })).toBe(false);
    expect(fitsKind('count', { type: 'double', value: '1.5' })).toBe(false);
  });
});
