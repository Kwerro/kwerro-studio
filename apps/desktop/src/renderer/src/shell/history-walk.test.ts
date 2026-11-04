// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { freshWalk, remember, walkHistory, type HistoryWalk } from './history-walk';

describe('walkHistory', () => {
  const history = ['newest', 'middle', 'oldest'];

  it('goes back through history and forward again to what was being typed', () => {
    let walk: HistoryWalk = freshWalk;
    const texts: string[] = [];
    const step = (direction: 'older' | 'newer') => {
      const next = walkHistory(history, walk, 'typing', direction);
      if (!next) return false;
      walk = next.walk;
      texts.push(next.text);
      return true;
    };
    expect(step('newer')).toBe(false);
    step('older');
    step('older');
    step('older');
    expect(step('older')).toBe(false);
    step('newer');
    step('newer');
    step('newer');
    expect(step('newer')).toBe(false);
    expect(texts).toEqual(['newest', 'middle', 'oldest', 'middle', 'newest', 'typing']);
  });

  it('has nowhere to go in an empty history', () => {
    expect(walkHistory([], freshWalk, 'x', 'older')).toBeNull();
  });
});

describe('remember', () => {
  it('puts an input first, once, within the limit', () => {
    expect(remember(['a', 'b', 'c'], 'b', 3)).toEqual(['b', 'a', 'c']);
    expect(remember(['a', 'b'], 'c', 2)).toEqual(['c', 'a']);
  });

  it('leaves out an input that may hold a password', () => {
    expect(remember(['a'], 'db.changeUserPassword("ann", "x")', 3)).toEqual(['a']);
    expect(remember(['a'], 'db.changeUserPassword("ann", passwordPrompt())', 3)).toEqual([
      'db.changeUserPassword("ann", passwordPrompt())',
      'a',
    ]);
  });
});
