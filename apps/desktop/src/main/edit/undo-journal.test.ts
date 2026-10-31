// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { BsonDocument } from '@burrowly/core';
import { UndoJournal, type ChangePlace } from './undo-journal';

const doc: BsonDocument = { type: 'document', fields: [] };
const id = { type: 'int32', value: '1' } as const;
const place = (connectionId: string): ChangePlace => ({
  connectionId,
  database: 'shop',
  collection: 'orders',
});
const insert = { kind: 'insert' as const, id, document: doc };

describe('UndoJournal', () => {
  it('lists a connection’s changes newest first', () => {
    let now = 0;
    const journal = new UndoJournal({ now: () => (now += 1) });
    const first = journal.add(place('a'), insert, 10);
    const other = journal.add(place('b'), insert, 10);
    const second = journal.add(place('a'), insert, 10);
    expect(journal.list('a').map((entry) => entry.undoId)).toEqual([second, first]);
    expect(journal.list('a')[0]).toMatchObject({ kind: 'insert', collection: 'orders', at: 3 });
    expect(journal.get(other)?.connectionId).toBe('b');
  });

  it('drops the oldest past its entry and size limits', () => {
    const journal = new UndoJournal({ maxEntries: 2, maxBytes: 100 });
    const a = journal.add(place('a'), insert, 10);
    const b = journal.add(place('a'), insert, 10);
    const c = journal.add(place('a'), insert, 10);
    expect(journal.get(a)).toBeUndefined();
    expect(journal.list('a').map((entry) => entry.undoId)).toEqual([c, b]);
    const big = journal.add(place('a'), insert, 95);
    expect(journal.list('a').map((entry) => entry.undoId)).toEqual([big]);
    // One entry larger than the limit is still kept: it is the only way back.
    const huge = journal.add(place('a'), insert, 500);
    expect(journal.list('a').map((entry) => entry.undoId)).toEqual([huge]);
  });

  it('forgets a connection, and single entries once undone', () => {
    const journal = new UndoJournal();
    const kept = journal.add(place('b'), insert, 1);
    const undone = journal.add(place('a'), insert, 1);
    journal.add(place('a'), insert, 1);
    journal.remove(undone);
    expect(journal.list('a')).toHaveLength(1);
    journal.forget('a');
    expect(journal.list('a')).toEqual([]);
    expect(journal.get(kept)).toBeDefined();
  });
});
