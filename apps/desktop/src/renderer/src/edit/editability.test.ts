// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { EditTargetResponse } from '@burrowly/shared';
import { editability, tabEditNotice, type EditContext } from './editability';

const COLLECTION: EditTargetResponse = {
  type: 'collection',
  capped: false,
  shardKey: [],
  documentEdits: true,
};

const context = (overrides: Partial<EditContext> = {}): EditContext => ({
  readOnly: false,
  target: COLLECTION,
  projected: false,
  bounded: false,
  ...overrides,
});

describe('editability', () => {
  it('allows everything on a writable collection', () => {
    const result = editability(context());
    expect(Object.values(result).every((reason) => reason === null)).toBe(true);
    expect(tabEditNotice(result)).toBeNull();
  });

  it('turns everything off on a read-only connection, whatever the collection', () => {
    for (const target of [COLLECTION, undefined, { ...COLLECTION, type: 'view' as const }]) {
      const result = editability(context({ readOnly: true, target }));
      expect(Object.values(result).every((reason) => reason === 'edit.off.readOnly')).toBe(true);
      expect(tabEditNotice(result)).toBe('edit.off.readOnly');
    }
  });

  it('turns everything off on views and while the collection is not known', () => {
    expect(tabEditNotice(editability(context({ target: { ...COLLECTION, type: 'view' } })))).toBe(
      'edit.off.view',
    );
    expect(tabEditNotice(editability(context({ target: undefined })))).toBe('edit.off.unknown');
  });

  it('keeps inserts and deletes on servers older than 5.0', () => {
    const result = editability(context({ target: { ...COLLECTION, documentEdits: false } }));
    expect(result).toMatchObject({
      insert: null,
      delete: null,
      editInline: 'edit.off.oldServer',
      editDocument: 'edit.off.oldServer',
    });
    expect(tabEditNotice(result)).toBeNull();
  });

  it('edits projected results as full documents only', () => {
    expect(editability(context({ projected: true }))).toMatchObject({
      editInline: 'edit.off.projected',
      editDocument: null,
    });
  });

  it('turns bulk operations off when the query has a skip or limit', () => {
    expect(editability(context({ bounded: true }))).toMatchObject({
      bulkUpdate: 'edit.off.bounded',
      bulkDelete: 'edit.off.bounded',
      delete: null,
    });
  });

  it('turns bulk operations off when a find has cursor options, keeping single edits', () => {
    expect(editability(context({ scripted: true }))).toMatchObject({
      bulkUpdate: 'edit.off.scripted',
      bulkDelete: 'edit.off.scripted',
      editInline: null,
      delete: null,
    });
  });
});
