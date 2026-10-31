// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical } from '@burrowly/core';
import {
  documentIndexOf,
  flattenDocuments,
  rowKeyOf,
  tableColumns,
  type ValueRow,
} from './document-rows';
import { cycleSort } from './page-state';

const docs = [
  parseCanonical(
    '{"_id":{"$numberInt":"1"},"name":"Ada","tags":["a","b"],"address":{"city":"Paris"},"empty":{}}',
  ),
  parseCanonical('{"_id":{"$numberInt":"2"},"age":{"$numberInt":"36"},"name":"Grace"}'),
];

const outline = (rows: ValueRow[]) =>
  rows.map((row) => {
    const label =
      row.label.kind === 'document'
        ? `#${row.label.number}`
        : row.label.kind === 'field'
          ? row.label.name
          : `[${row.label.index}]`;
    const marker = row.expandable ? (row.expanded ? '-' : '+') : ' ';
    return `${'  '.repeat(row.depth)}${marker}${label}`;
  });

describe('flattenDocuments', () => {
  it('expands documents and leaves nested values collapsed', () => {
    expect(outline(flattenDocuments(docs, 51, new Set()))).toEqual([
      '-#51',
      '   _id',
      '   name',
      '  +tags',
      '  +address',
      // An empty document has nothing to expand.
      '   empty',
      '-#52',
      '   _id',
      '   age',
      '   name',
    ]);
  });

  it('flips the rows the user toggled', () => {
    const toggled = new Set(['doc:0/"tags"', 'doc:1']);
    expect(outline(flattenDocuments(docs, 1, toggled))).toEqual([
      '-#1',
      '   _id',
      '   name',
      '  -tags',
      '     [0]',
      '     [1]',
      '  +address',
      '   empty',
      '+#2',
    ]);
  });

  it('links rows to their parents and counts siblings', () => {
    const rows = flattenDocuments(docs, 1, new Set(['doc:0/"tags"']));
    const item = rows.find((row) => row.key === 'doc:0/"tags"/1');
    expect(item).toMatchObject({ parentKey: 'doc:0/"tags"', depth: 2, position: 2, setSize: 2 });
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });
});

describe('tableColumns', () => {
  it('puts _id first, then fields in order of first appearance', () => {
    expect(tableColumns(docs)).toEqual(['_id', 'name', 'tags', 'address', 'empty', 'age']);
  });

  it('leaves out _id when no document has one', () => {
    expect(tableColumns([parseCanonical('{"a":1}')])).toEqual(['a']);
  });
});

describe('cycleSort', () => {
  it('cycles one field through ascending, descending and off', () => {
    expect(cycleSort([], 'name', false)).toEqual([['name', 1]]);
    expect(cycleSort([['name', 1]], 'name', false)).toEqual([['name', -1]]);
    expect(cycleSort([['name', -1]], 'name', false)).toEqual([]);
    expect(cycleSort([['age', 1]], 'name', false)).toEqual([['name', 1]]);
  });

  it('adds, changes and removes fields with Shift', () => {
    let sort = cycleSort([['age', 1]], 'name', true);
    expect(sort).toEqual([
      ['age', 1],
      ['name', 1],
    ]);
    sort = cycleSort(sort, 'age', true);
    expect(sort).toEqual([
      ['age', -1],
      ['name', 1],
    ]);
    expect(cycleSort(sort, 'age', true)).toEqual([['name', 1]]);
  });
});

describe('rowKeyOf', () => {
  it('names the same row as flattenDocuments, with its path', () => {
    const document = parseCanonical('{"a":{"b.c":[{"d":1}]}}');
    const rows = flattenDocuments(
      [document],
      1,
      new Set(['doc:0/"a"', 'doc:0/"a"/"b.c"', 'doc:0/"a"/"b.c"/0']),
    );
    const deepest = rows.at(-1)!;
    expect(deepest.path).toEqual(['a', 'b.c', 0, 'd']);
    expect(rowKeyOf(0, deepest.path)).toBe(deepest.key);
    expect(documentIndexOf(rowKeyOf(12, ['x']))).toBe(12);
  });
});
