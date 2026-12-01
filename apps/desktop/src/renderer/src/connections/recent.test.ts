// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { StoredConnection } from '@kwerro/shared';
import { RECENT_KEPT, parseUses, recentConnections, withUse } from './recent';

const connection = (id: string) => ({ profile: { id, name: id } }) as unknown as StoredConnection;

describe('withUse', () => {
  it('puts the connection first, once', () => {
    const list = withUse(withUse(withUse([], 'a', 1), 'b', 2), 'a', 3);
    expect(list).toEqual([
      { id: 'a', at: 3 },
      { id: 'b', at: 2 },
    ]);
  });

  it('keeps no more than RECENT_KEPT', () => {
    let list = withUse([], 'first', 0);
    for (let i = 1; i <= RECENT_KEPT; i += 1) list = withUse(list, `c${i}`, i);
    expect(list).toHaveLength(RECENT_KEPT);
    expect(list.some((use) => use.id === 'first')).toBe(false);
  });
});

describe('recentConnections', () => {
  it('lists saved connections, the last used first, skipping deleted ones', () => {
    const uses = [
      { id: 'b', at: 3 },
      { id: 'gone', at: 2 },
      { id: 'a', at: 1 },
    ];
    const result = recentConnections(uses, [connection('a'), connection('b'), connection('c')]);
    expect(result.map((c) => c.profile.id)).toEqual(['b', 'a']);
  });

  it('shows at most the number asked for', () => {
    const uses = ['a', 'b', 'c'].map((id, at) => ({ id, at }));
    const all = ['a', 'b', 'c'].map(connection);
    expect(recentConnections(uses, all, 2)).toHaveLength(2);
  });
});

describe('parseUses', () => {
  it('reads what it wrote', () => {
    const list = [{ id: 'a', at: 1 }];
    expect(parseUses(JSON.stringify(list))).toEqual(list);
  });

  it.each([null, '', 'not json', '{}', '[1, {"id": 2, "at": 1}, {"id": "a"}]'])(
    'drops anything else: %j',
    (text) => {
      expect(parseUses(text)).toEqual([]);
    },
  );
});
