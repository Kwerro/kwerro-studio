// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  callAt,
  chainBefore,
  completionContext,
  completions,
  hoverAt,
  parametersOf,
  receiverOf,
} from './shell-editor-help';

/** The text with `|` marking the cursor, and the cursor's offset. */
const at = (marked: string): [string, number] => [marked.replace('|', ''), marked.indexOf('|')];

const contextOf = (marked: string) => completionContext(...at(marked), 'shop');
const labels = (marked: string, collections: string[] = [], globals: string[] = []) =>
  completions(contextOf(marked), { collections, globals }).map(({ label }) => label);

describe('chains', () => {
  it('reads the chain before a dot, through arguments and strings', () => {
    const text = 'x = db.items.find({ a: "b)" }).sort({ n: -1 }).';
    expect(chainBefore(text, text.length - 1)).toBe('db.items.find({ a: "b)" }).sort({ n: -1 })');
    expect(chainBefore('foo(1, db.', 9)).toBe('db');
    expect(chainBefore('(db).', 4)).toBeUndefined();
  });

  it('follows each step to the object it ends at', () => {
    const of = (chain: string) => receiverOf(chain, 'shop');
    expect(of('db')).toEqual({ topic: 'database', database: 'shop' });
    expect(of('db.getSiblingDB("admin")')).toEqual({ topic: 'database', database: 'admin' });
    expect(of('db.items')).toEqual({ topic: 'collection' });
    expect(of('db.getCollection("a-b")')).toEqual({ topic: 'collection' });
    expect(of('db.items.find({}).sort({ a: 1 }).limit(2)')).toEqual({ topic: 'cursor' });
    expect(of('db.items.explain("executionStats")')).toEqual({ topic: 'explainable' });
    expect(of('db.items.explain().find()')).toEqual({ topic: 'cursor' });
    expect(of('db.items.initializeOrderedBulkOp().find({}).upsert()')).toEqual({
      topic: 'bulkFind',
    });
    expect(of('db.items.watch()')).toEqual({ topic: 'changeStream' });
    expect(of('db.getMongo().startSession()')).toEqual({ topic: 'session' });
    expect(of('db.getMongo().startSession().getDatabase("x")')).toEqual({ topic: 'database' });
    expect(of('rs')).toEqual({ topic: 'rs' });
    // What it cannot place offers nothing: a method's result, an unknown name.
    expect(of('db.items.find().toArray()')).toBeUndefined();
    expect(of('db.items.countDocuments()')).toBeUndefined();
    expect(of('cursor')).toBeUndefined();
  });
});

describe('completion', () => {
  it('offers collections and database methods after db.', () => {
    const offered = labels('db.|', ['items', 'odd-name']);
    expect(offered.slice(0, 2)).toEqual(['items', 'odd-name']);
    expect(offered).toContain('getCollectionNames');
    const odd = completions(contextOf('db.|'), { collections: ['odd-name'], globals: [] })[0];
    expect(odd?.insertText).toBe('getCollection("odd-name")');
  });

  it('offers each object’s methods, with how each is called', () => {
    expect(labels('db.items.|')).toContain('insertOne');
    expect(labels('db.items.find().|')).toEqual(expect.arrayContaining(['sort', 'toArray']));
    expect(labels('db.items.find().|')).not.toContain('insertOne');
    expect(labels('rs.|')).toContain('status');
    expect(labels('db.items.watch().|')).toContain('tryNext');
    const [first] = completions(contextOf('db.items.f|'), { collections: [], globals: [] }).filter(
      ({ label }) => label === 'find',
    );
    expect(first).toMatchObject({ detail: 'find(filter?, projection?, options?)' });
  });

  it('offers globals and shell words, and the words after show', () => {
    expect(labels('|', [], ['myVar'])).toEqual(expect.arrayContaining(['db', 'use', 'myVar']));
    expect(labels('show |')).toEqual(['dbs', 'collections', 'users', 'roles', 'profile']);
  });

  it('offers nothing in strings and comments, or after what it cannot place', () => {
    expect(labels('db.getCollection("it|')).toEqual([]);
    expect(labels('// db.|')).toEqual([]);
    expect(labels('db.items.find().toArray().|')).toEqual([]);
  });
});

describe('argument hints and hover', () => {
  it('finds the call the cursor is in, and the argument it is at', () => {
    expect(callAt(...at('db.items.find({ a: [1, 2] }, |'), 'shop')).toMatchObject({
      entry: { usage: 'find(filter?, projection?, options?)' },
      parameters: ['filter?', 'projection?', 'options?'],
      argument: 1,
    });
    expect(callAt(...at('db.items.insertMany([{}, {}], |'), 'shop')?.argument).toBe(1);
    expect(callAt(...at('foo(|'), 'shop')).toBeUndefined();
    expect(parametersOf('insertMany([documents], options?)')).toEqual(['[documents]', 'options?']);
  });

  it('explains the name under the cursor', () => {
    expect(hoverAt(...at('db.items.fi|nd()'), 'shop')?.entry.usage).toBe(
      'find(filter?, projection?, options?)',
    );
    expect(hoverAt(...at('us|e shop'), 'shop')?.entry.usage).toBe('use <database>');
    expect(hoverAt(...at('nothing|Here'), 'shop')).toBeUndefined();
  });
});
