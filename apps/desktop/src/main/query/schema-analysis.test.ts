// SPDX-License-Identifier: GPL-3.0-or-later

import { Double, Int32, Long, ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { MAX_SCHEMA_FIELDS, SCHEMA_VALUE_TEXT } from '@burrowly/shared';
import { SchemaAnalyzer, VALUE_BUDGET_BYTES } from './schema-analysis';

function analyse(documents: Record<string, unknown>[]) {
  const analyzer = new SchemaAnalyzer();
  for (const document of documents) analyzer.add(document);
  return analyzer.result();
}

const field = (result: ReturnType<typeof analyse>, path: string) =>
  result.fields.find((entry) => entry.path === path);

describe('SchemaAnalyzer', () => {
  it('counts how often each path appears and with which types, mixed types included', () => {
    const result = analyse([
      { _id: new ObjectId(), age: new Int32(30) },
      { _id: new ObjectId(), age: '31' },
      { _id: new ObjectId(), age: null },
      { _id: new ObjectId() },
    ]);
    expect(result.sampled).toBe(4);
    expect(field(result, 'age')).toMatchObject({
      count: 3,
      types: expect.arrayContaining([
        { type: 'int', count: 1 },
        { type: 'string', count: 1 },
        { type: 'null', count: 1 },
      ]) as unknown,
    });
    expect(field(result, '_id')?.count).toBe(4);
  });

  it('follows nested documents and arrays, describing scalar items under path[]', () => {
    const result = analyse([
      { address: { city: 'Paris' }, tags: ['a', 'b'], lines: [{ sku: 'x' }, { sku: 'y' }] },
      { address: { city: 'Lyon' }, tags: [] },
    ]);
    expect(field(result, 'address.city')).toMatchObject({ count: 2 });
    expect(field(result, 'tags')).toMatchObject({
      types: [{ type: 'array', count: 2 }],
      arrays: { min: 0, max: 2, mean: 1 },
    });
    expect(field(result, 'tags[]')).toMatchObject({
      count: 1,
      top: expect.arrayContaining([{ value: '"a"', count: 1 }]) as unknown,
    });
    // Documents in an array count once per document, as MongoDB paths address them.
    expect(field(result, 'lines.sku')).toMatchObject({
      count: 1,
      distinct: { count: 2, more: false },
    });
  });

  it('lists the most common values, with their types kept, and counts distinct ones', () => {
    const result = analyse([
      ...Array.from({ length: 5 }, () => ({ status: 'A', n: new Long(1) })),
      ...Array.from({ length: 3 }, () => ({ status: 'B', n: new Long(2) })),
      { status: 'C', n: new Long(2) },
    ]);
    expect(field(result, 'status')?.top).toEqual([
      { value: '"A"', count: 5 },
      { value: '"B"', count: 3 },
      { value: '"C"', count: 1 },
    ]);
    expect(field(result, 'status')?.distinct).toEqual({ count: 3, more: false });
    expect(field(result, 'n')?.top).toEqual([
      { value: '{"$numberLong":"1"}', count: 5 },
      { value: '{"$numberLong":"2"}', count: 4 },
    ]);
  });

  it('gives number and date ranges with a histogram, and string lengths', () => {
    const start = Date.UTC(2026, 0, 1);
    const result = analyse(
      Array.from({ length: 100 }, (_, i) => ({
        price: new Double(i),
        at: new Date(start + i * 86_400_000),
        name: 'x'.repeat(1 + (i % 10)),
      })),
    );
    const price = field(result, 'price')?.numbers;
    expect(price).toMatchObject({ min: 0, max: 99, mean: 49.5, sampledForHistogram: 100 });
    expect(price?.histogram).toHaveLength(20);
    expect(price?.histogram.reduce((sum, bin) => sum + bin.count, 0)).toBe(100);
    expect(field(result, 'at')?.dates).toMatchObject({ min: start, max: start + 99 * 86_400_000 });
    expect(field(result, 'name')?.strings).toEqual({ min: 1, max: 10, mean: 5.5 });
  });

  it('cuts long values and says so', () => {
    const long = 'y'.repeat(500);
    const [top] = field(analyse([{ text: long }]), 'text')?.top ?? [];
    expect(top?.value).toHaveLength(SCHEMA_VALUE_TEXT);
    expect(top?.cut).toBe(true);
  });

  it('stops at the path limit and says so', () => {
    const wide = Object.fromEntries(
      Array.from({ length: MAX_SCHEMA_FIELDS + 10 }, (_, i) => [`f${i}`, i]),
    );
    const result = analyse([wide]);
    expect(result.fields).toHaveLength(MAX_SCHEMA_FIELDS);
    expect(result.truncated).toBe(true);
  });

  it('stops counting values once the budget is spent, and goes on counting types', () => {
    // Enough distinct values, each about 100 characters, to spend the budget.
    const count = Math.ceil(VALUE_BUDGET_BYTES / 200) + 10;
    const analyzer = new SchemaAnalyzer();
    for (let i = 0; i < count; i += 1) {
      analyzer.add({ [`p${i % 900}`]: `${i}-${'z'.repeat(95)}` });
    }
    analyzer.add({ late: 'value' });
    const result = analyzer.result();
    expect(result.valuesCut).toBe(true);
    expect(result.fields.find((entry) => entry.path === 'late')).toMatchObject({
      count: 1,
      types: [{ type: 'string', count: 1 }],
    });
    expect(result.fields.find((entry) => entry.path === 'late')?.top).toBeUndefined();
  });
});
