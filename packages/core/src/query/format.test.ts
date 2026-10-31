// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { Sort } from '@burrowly/shared';
import { keyText, sortText } from './format';
import { parseQuerySort } from './parse';

describe('sortText', () => {
  it('writes no sort as empty text', () => {
    expect(sortText([])).toBe('');
  });

  it('leaves plain keys and dotted paths bare and quotes the rest', () => {
    expect(
      sortText([
        ['age', -1],
        ['address.city', 1],
        ['first name', 1],
        ['2', -1],
      ]),
    ).toBe('{ age: -1, address.city: 1, "first name": 1, "2": -1 }');
    expect(keyText('naïve')).toBe('"naïve"');
    expect(keyText('a"b')).toBe('"a\\"b"');
  });

  it('reads back to the same pairs', () => {
    const sort: Sort = [
      ['b', -1],
      ['2', 1],
      ['a.b.c', 1],
      ['with space', -1],
      ['quote"d', 1],
      ['ünï', -1],
    ];
    expect(parseQuerySort(sortText(sort))).toEqual({ ok: true, value: sort });
  });
});
