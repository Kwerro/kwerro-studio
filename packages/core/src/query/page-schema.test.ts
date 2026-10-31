// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical } from '../ejson/value';
import { schemaOfDocuments } from './page-schema';

describe('schemaOfDocuments', () => {
  it('lists paths and types the way a sample does', () => {
    const documents = [
      {
        _id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f0' },
        n: { $numberLong: '5' },
        items: [{ sku: 'a' }, { sku: 'b' }],
      },
      { _id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f1' }, n: 'five', at: { $date: { $numberLong: '0' } } },
    ].map((document) => parseCanonical(JSON.stringify(document)));
    expect(schemaOfDocuments(documents)).toEqual([
      { path: '_id', count: 2, types: [{ type: 'objectId', count: 2 }] },
      {
        path: 'n',
        count: 2,
        types: [
          { type: 'long', count: 1 },
          { type: 'string', count: 1 },
        ],
      },
      { path: 'at', count: 1, types: [{ type: 'date', count: 1 }] },
      { path: 'items', count: 1, types: [{ type: 'array', count: 1 }] },
      { path: 'items.sku', count: 1, types: [{ type: 'string', count: 1 }] },
    ]);
  });
});
