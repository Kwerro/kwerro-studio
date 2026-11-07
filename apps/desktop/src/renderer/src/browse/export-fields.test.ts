// SPDX-License-Identifier: GPL-3.0-or-later

import type { SchemaField } from '@burrowly/shared';
import { describe, expect, it } from 'vitest';
import { exportFields, fieldRows, moved, type FieldRow } from './export-fields';

const field = (
  path: string,
  type: SchemaField['types'][number]['type'] = 'string',
): SchemaField => ({
  path,
  count: 1,
  types: [{ type, count: 1 }],
});

const row = (source: string, target = source, included = true): FieldRow => ({
  source,
  target,
  included,
});

describe('fieldRows', () => {
  it('lists the deepest paths', () => {
    const rows = fieldRows([field('_id'), field('a', 'object'), field('a.b'), field('a.c')]);
    expect(rows.map(({ source }) => source)).toEqual(['_id', 'a.b', 'a.c']);
  });

  it('keeps an array whole', () => {
    const rows = fieldRows([field('tags', 'array'), field('tags.name'), field('tagsmore')]);
    expect(rows.map(({ source }) => source)).toEqual(['tags', 'tagsmore']);
  });

  it('starts with every field kept as it is', () => {
    expect(fieldRows([field('a')])).toEqual([row('a')]);
  });
});

describe('exportFields', () => {
  const original = [row('a'), row('b'), row('c')];

  it('sends nothing when nothing changed, so BSON stays exact', () => {
    expect(exportFields(original, original)).toBeUndefined();
  });

  it('sends only renames and skips, so the rest keep their place', () => {
    expect(exportFields([row('a', 'x'), row('b', 'b', false), row('c')], original)).toEqual([
      { source: 'a', target: 'x' },
      { source: 'b', target: null },
    ]);
  });

  it('sends every field when the order changed', () => {
    expect(exportFields([row('b'), row('a'), row('c', 'c', false)], original)).toEqual([
      { source: 'b', target: 'b' },
      { source: 'a', target: 'a' },
      { source: 'c', target: null },
    ]);
  });
});

describe('moved', () => {
  const rows = [row('a'), row('b'), row('c')];
  const names = (list: FieldRow[]) => list.map(({ source }) => source);

  it('moves a row up and down', () => {
    expect(names(moved(rows, 1, -1))).toEqual(['b', 'a', 'c']);
    expect(names(moved(rows, 1, 1))).toEqual(['a', 'c', 'b']);
  });

  it('leaves rows at the ends where they are', () => {
    expect(names(moved(rows, 0, -1))).toEqual(['a', 'b', 'c']);
    expect(names(moved(rows, 2, 1))).toEqual(['a', 'b', 'c']);
  });
});
