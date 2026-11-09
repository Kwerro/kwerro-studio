// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { fuzzyMatch, rankByFuzzyMatch } from './fuzzy-match';

describe('fuzzyMatch', () => {
  it('needs every character, in order, ignoring case', () => {
    expect(fuzzyMatch('nc', 'New connection')).not.toBeNull();
    expect(fuzzyMatch('NC', 'new connection')).not.toBeNull();
    expect(fuzzyMatch('cn', 'New connection')).not.toBeNull();
    expect(fuzzyMatch('xyz', 'New connection')).toBeNull();
    expect(fuzzyMatch('connections', 'connection')).toBeNull();
  });

  it('matches everything with an empty query', () => {
    expect(fuzzyMatch('  ', 'anything')).toEqual({ score: 0, positions: [] });
  });

  it('marks the characters it matched, preferring word starts', () => {
    expect(fuzzyMatch('nc', 'New connection')?.positions).toEqual([0, 4]);
    expect(fuzzyMatch('sh', 'Open a shell')?.positions).toEqual([7, 8]);
  });

  it('prefers runs to scattered characters', () => {
    expect(fuzzyMatch('ab', 'a-x ab')?.positions).toEqual([4, 5]);
  });

  it('finds camelCase and dotted words', () => {
    expect(fuzzyMatch('ui', 'userInfo')?.positions).toEqual([0, 4]);
    expect(fuzzyMatch('so', 'shop.orders')?.positions).toEqual([0, 5]);
  });
});

describe('rankByFuzzyMatch', () => {
  const items = ['Run cursor', 'New connection', 'Close tab', 'Next tab'];

  it('puts word-start matches first', () => {
    expect(rankByFuzzyMatch('nc', items, (item) => item).map(({ item }) => item)).toEqual([
      'New connection',
      'Run cursor',
    ]);
  });

  it('keeps the order for an empty query', () => {
    expect(rankByFuzzyMatch('', items, (item) => item).map(({ item }) => item)).toEqual(items);
  });

  it('keeps the order of equal scores', () => {
    const equal = ['Close tab', 'Clone tab'];
    expect(rankByFuzzyMatch('tab', equal, (item) => item).map(({ item }) => item)).toEqual(equal);
    expect(
      rankByFuzzyMatch('tab', [...equal].reverse(), (item) => item).map(({ item }) => item),
    ).toEqual([...equal].reverse());
  });

  it('prefers an earlier match', () => {
    expect(rankByFuzzyMatch('tab', items, (item) => item).map(({ item }) => item)).toEqual([
      'Next tab',
      'Close tab',
    ]);
  });
});
