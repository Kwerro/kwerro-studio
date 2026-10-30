// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { pageSort } from './paging';

describe('pageSort', () => {
  it('sorts by _id when nothing else is asked for', () => {
    expect(pageSort([])).toEqual([['_id', 1]]);
  });

  it('adds _id after the requested fields, keeping their order', () => {
    expect(
      pageSort([
        ['2', -1],
        ['name', 1],
      ]),
    ).toEqual([
      ['2', -1],
      ['name', 1],
      ['_id', 1],
    ]);
  });

  it('keeps an explicit _id where and how the user put it', () => {
    expect(
      pageSort([
        ['_id', -1],
        ['name', 1],
      ]),
    ).toEqual([
      ['_id', -1],
      ['name', 1],
    ]);
  });
});
