// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical, type BsonValue } from '@kwerro/core';
import { idFilter, nothingSelected, selectedIds, toggled } from './row-selection';

const doc = (json: string): BsonValue => parseCanonical(json);

describe('toggled', () => {
  it('ticks and unticks one document', () => {
    const one = toggled(nothingSelected, 2, false);
    expect([...one.indexes]).toEqual([2]);
    expect(toggled(one, 2, false).indexes.size).toBe(0);
  });

  it('ticks or unticks a range like the box it started from', () => {
    const from = toggled(nothingSelected, 1, false);
    expect([...toggled(from, 4, true).indexes].sort()).toEqual([1, 2, 3, 4]);
    const all = toggled(toggled(from, 4, true), 3, false);
    // The anchor (3) is now unticked: a range from it unticks.
    expect([...toggled(all, 1, true).indexes]).toEqual([4]);
  });

  it('ticks one document when a range has nowhere to start', () => {
    expect([...toggled(nothingSelected, 3, true).indexes]).toEqual([3]);
  });
});

describe('selectedIds and idFilter', () => {
  const documents = [
    doc('{"_id": {"$oid": "65a1b2c3d4e5f60718293a4b"}, "n": 1}'),
    doc('{"n": 2}'),
    doc('{"_id": "text", "n": 3}'),
  ];

  it('lists ticked documents’ _ids in page order, leaving out documents without one', () => {
    const selected = { indexes: new Set([2, 1, 0]), anchor: null };
    const ids = selectedIds(documents, selected);
    expect(ids).toHaveLength(2);
    expect(idFilter(ids)).toBe(`{ _id: { $in: [ObjectId("65a1b2c3d4e5f60718293a4b"), "text"] } }`);
  });
});
