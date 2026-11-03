// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { SHELL_PRINT_MAX_LENGTH, SHELL_VALUE_MAX_LENGTH } from '@burrowly/shared';
import { CUT_SHORT, inspect } from './inspect';
import { PRINT_MAX_LENGTH, VALUE_MAX_LENGTH } from './limits';

const show = (value: unknown): string => inspect(value, 10_000);

describe('inspect', () => {
  it('shows scalars', () => {
    expect(show('top-level text')).toBe('top-level text');
    expect(show(42)).toBe('42');
    expect(show(-0)).toBe('-0');
    expect(show(12n)).toBe('12n');
    expect(show(true)).toBe('true');
    expect(show(null)).toBe('null');
    expect(show(undefined)).toBe('undefined');
    expect(show(Symbol('s'))).toBe('Symbol(s)');
    expect(show(new Date(Date.UTC(2026, 10, 3)))).toBe('ISODate("2026-11-03T00:00:00.000Z")');
    expect(show(new Date(Number.NaN))).toBe('Invalid Date');
    expect(show(/a+b/gi)).toBe('/a+b/gi');
    expect(show(new TypeError('bad'))).toBe('TypeError: bad');
  });

  it('names functions and classes', () => {
    expect(show(function named() {})).toBe('[Function: named]');
    expect(show(() => 1)).toBe('[Function (anonymous)]');
    expect(show(class Thing {})).toBe('[class Thing]');
  });

  it('keeps small objects and arrays on one line, quoting strings and odd keys', () => {
    expect(show({ a: 1, b: [1, 'two'], 'odd key': null })).toBe(
      '{ a: 1, b: [ 1, "two" ], "odd key": null }',
    );
    expect(show([])).toBe('[]');
    expect(show({})).toBe('{}');
    expect(show(new Map([['k', 1]]))).toBe('Map { k: 1 }');
    expect(show(new Set([1, 2]))).toBe('Set { 1, 2 }');
  });

  it('indents values too wide for one line', () => {
    const value = {
      name: 'a fairly long name',
      tags: ['one', 'two', 'three'],
      nested: { deep: 1 },
    };
    expect(show({ ...value, more: 'x'.repeat(30) })).toBe(
      [
        '{',
        '  name: "a fairly long name",',
        '  tags: [ "one", "two", "three" ],',
        '  nested: { deep: 1 },',
        `  more: "${'x'.repeat(30)}"`,
        '}',
      ].join('\n'),
    );
  });

  it('marks cycles, deep nesting and long lists', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic['self'] = cyclic;
    expect(show(cyclic)).toBe('{ a: 1, self: [Circular] }');
    expect(show({ a: { b: { c: { d: { e: { f: { g: 1 } } } } } } })).toBe(
      '{ a: { b: { c: { d: { e: { f: [Object] } } } } } }',
    );
    const long = show(Array.from({ length: 105 }, (_, index) => index));
    expect(long.endsWith(',\n  … 5 more\n]')).toBe(true);
  });

  it('shows a getter that throws as a marker', () => {
    const value = {
      get broken(): never {
        throw new Error('no');
      },
    };
    expect(show(value)).toBe('{ broken: [Getter threw] }');
  });

  it('stops at the length limit and says so', () => {
    expect(inspect('x'.repeat(50), 10)).toBe(`${'x'.repeat(10)}${CUT_SHORT}`);
    const text = inspect(
      Array.from({ length: 50 }, () => 'item'),
      40,
    );
    expect(text.endsWith(CUT_SHORT)).toBe(true);
    expect(text.length).toBe(40 + CUT_SHORT.length);
  });
});

describe('limits', () => {
  it('match the protocol', () => {
    expect(PRINT_MAX_LENGTH).toBe(SHELL_PRINT_MAX_LENGTH);
    expect(VALUE_MAX_LENGTH).toBe(SHELL_VALUE_MAX_LENGTH);
  });
});
