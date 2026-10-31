// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { BsonDocument } from '@burrowly/core';
import { draftKey, withDraft, type DocumentDraft } from './drafts';

const doc = (n: string): BsonDocument => ({
  type: 'document',
  fields: [
    ['_id', { type: 'int32', value: '1' }],
    ['n', { type: 'int32', value: n }],
  ],
});

const draft = (edited: string): DocumentDraft => ({
  key: draftKey('people', { type: 'int32', value: '1' }),
  collection: 'people',
  id: { type: 'int32', value: '1' },
  original: doc('1'),
  edited: doc(edited),
});

describe('drafts', () => {
  it('keys documents by collection and _id as written', () => {
    expect(draftKey('people', { type: 'objectId', hex: 'ab'.repeat(12) })).toBe(
      `people\u0000ObjectId("${'ab'.repeat(12)}")`,
    );
  });

  it('replaces the draft of the same document, and drops it when back to the original', () => {
    const first = withDraft([], draft('2'));
    expect(first).toHaveLength(1);
    const second = withDraft(first, draft('3'));
    expect(second).toEqual([draft('3')]);
    expect(withDraft(second, draft('1'))).toEqual([]);
  });
});
