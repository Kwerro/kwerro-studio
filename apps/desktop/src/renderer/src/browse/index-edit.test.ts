// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { IndexInfo } from '@burrowly/shared';
import { editRefusal, specOfIndex } from './index-edit';

const index = (overrides: Partial<IndexInfo> = {}): IndexInfo => ({
  name: 'age_1',
  key: [['age', '1']],
  unique: false,
  sparse: false,
  hidden: false,
  ...overrides,
});

describe('editRefusal', () => {
  it('edits plain, compound, TTL, partial and collated indexes', () => {
    expect(editRefusal(index())).toBeNull();
    expect(
      editRefusal(
        index({
          key: [
            ['a', '1'],
            ['b', '-1'],
          ],
          otherOptions: '{"collation":{"locale":"en","strength":{"$numberInt":"2"}}}',
        }),
      ),
    ).toBeNull();
    // Options the server adds by itself do not get in the way.
    expect(
      editRefusal(
        index({
          key: [['at', '2dsphere']],
          otherOptions: '{"2dsphereIndexVersion":{"$numberInt":"3"}}',
        }),
      ),
    ).toBeNull();
  });

  it('refuses the _id index, text indexes and options the form cannot hold', () => {
    expect(editRefusal(index({ name: '_id_', key: [['_id', '1']] }))).toBe('indexes.edit.off.id');
    expect(
      editRefusal(
        index({
          key: [
            ['_fts', 'text'],
            ['_ftsx', '1'],
          ],
        }),
      ),
    ).toBe('indexes.edit.off.text');
    expect(editRefusal(index({ otherOptions: '{"bits":{"$numberInt":"26"}}' }))).toBe(
      'indexes.edit.off.options',
    );
    expect(editRefusal(index({ key: [['a', 'columnstore']] }))).toBe('indexes.edit.off.options');
  });
});

describe('specOfIndex', () => {
  it('fills the form with the index as it is, in plain Extended JSON', () => {
    expect(
      specOfIndex(
        index({
          name: 'by_age',
          key: [
            ['age', '-1'],
            ['name', '1'],
          ],
          unique: true,
          hidden: true,
          expireAfterSeconds: 3600,
          partialFilterExpression: '{"age":{"$gt":{"$numberInt":"18"}}}',
          otherOptions:
            '{"collation":{"locale":"en","strength":{"$numberInt":"2"}},"default_language":"french"}',
        }),
      ),
    ).toEqual({
      keys: [
        { field: 'age', kind: '-1' },
        { field: 'name', kind: '1' },
      ],
      name: 'by_age',
      unique: true,
      hidden: true,
      expireAfterSeconds: 3600,
      partialFilterExpression: '{"age":{"$gt":18}}',
      collation: '{"locale":"en","strength":2}',
      defaultLanguage: 'french',
    });
  });

  it('leaves out what the index does not have', () => {
    expect(specOfIndex(index())).toEqual({ keys: [{ field: 'age', kind: '1' }], name: 'age_1' });
  });
});
