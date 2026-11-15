// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  addField,
  appendItem,
  diffDocuments,
  documentId,
  hasField,
  literalText,
  removeAt,
  renameAt,
  setValueAt,
  valueAt,
  type BsonDocument,
  type BsonValue,
  type PathSegment,
} from '@burrowly/core';
import type { MenuItem } from '@burrowly/ui';
import { resultsQueryKeys, shownTarget } from '../browse/document-queries';
import { menuGroups } from '../browse/copy-menu';
import { rowKeyOf } from '../browse/document-rows';
import type { CollectionTab } from '../browse/store';
import { errorMessage } from '../error-message';
import { t, type MessageKey } from '../i18n';
import { draftKey, useDrafts, useTabDrafts, type DocumentDraft } from './drafts';
import { tabEditNotice, type Editability } from './editability';
import { fieldRules, type FieldRules, type Rule } from './field-rules';

/** A place in one document of the page. */
export interface DocumentPlace {
  index: number;
  path: PathSegment[];
}

export type InlineEdit = DocumentPlace & { kind: 'value' | 'name' };
export type PendingAdd = DocumentPlace & { kind: 'field' | 'item' };

const pathKey = (path: PathSegment[]): string => JSON.stringify(path);

export const samePlace = (a: DocumentPlace, b: DocumentPlace): boolean =>
  a.index === b.index && pathKey(a.path) === pathKey(b.path);

function item(label: MessageKey, rule: Rule, onSelect: () => void): MenuItem[] {
  if (rule === undefined) return [];
  return [{ label: t(label), onSelect, disabled: rule !== null, ...(rule && { hint: t(rule) }) }];
}

export interface InlineEditingOptions {
  tab: CollectionTab;
  /** The page as read from the server. */
  documents: BsonValue[] | undefined;
  editable: Editability;
  shardKey: string[] | null;
  /** Shows the whole document, read-only: its `_id` when it has one, and the page's copy. */
  viewDocument: (document: BsonValue, id: BsonValue | undefined) => void;
  /** Opens the whole-document editor. */
  editDocument: (id: BsonValue) => void;
  /** Opens the editor on a copy of the document, to insert. */
  cloneDocument: (id: BsonValue) => void;
  /** Asks to delete the document. */
  deleteDocument: (id: BsonValue) => void;
  /** Says what a save did; with the undo id when one document was saved. */
  onNotice: (notice: MessageKey, undoId?: string) => void;
}

/**
 * Changes made in place, in the tree or the table. They are staged per
 * document and saved together: one compare-and-set write per document,
 * against the version the user started editing from.
 */
export function useInlineEditing({
  tab,
  documents,
  editable,
  shardKey,
  viewDocument,
  editDocument,
  cloneDocument,
  deleteDocument,
  onNotice,
}: InlineEditingOptions) {
  const queryClient = useQueryClient();
  const drafts = useTabDrafts(tab.id);
  const { put, update, remove } = useDrafts.getState();
  const target = shownTarget(tab);
  const [editing, setEditing] = useState<InlineEdit | null>(null);
  const [adding, setAdding] = useState<PendingAdd | null>(null);
  const [saving, setSaving] = useState(false);
  const tabOff = tabEditNotice(editable) !== null;

  /** The page with each document's staged changes applied. */
  const entries = useMemo(
    () =>
      (documents ?? []).map((original) => {
        const id = original.type === 'document' ? documentId(original) : undefined;
        const key = id ? draftKey(target.collection, id) : undefined;
        const draft = key ? drafts.find((entry) => entry.key === key) : undefined;
        const changed = new Set(
          draft
            ? diffDocuments(draft.original, draft.edited).map((change) => pathKey(change.path))
            : [],
        );
        return { original, id, key, draft, shown: draft?.edited ?? original, changed };
      }),
    [documents, drafts, target.collection],
  );
  const shown = useMemo(() => entries.map((entry) => entry.shown), [entries]);

  const rules = (index: number, path: PathSegment[]): FieldRules | undefined => {
    const entry = entries[index];
    const value = entry && valueAt(entry.shown, path);
    if (!entry || !value || tabOff) return undefined;
    return fieldRules({
      editInline: editable.editInline,
      hasId: entry.id !== undefined,
      shardKey,
      path,
      value,
    });
  };

  /** Stages a change to a document of the page. */
  const change = (index: number, edit: (document: BsonDocument) => BsonDocument): void => {
    const entry = entries[index];
    if (!entry?.id || !entry.key || entry.shown.type !== 'document') return;
    const original = entry.draft?.original ?? entry.original;
    if (original.type !== 'document') return;
    put(tab.id, {
      key: entry.key,
      collection: target.collection,
      id: entry.id,
      original,
      edited: edit(entry.shown),
    });
  };

  const startEdit = (edit: InlineEdit): void => {
    const rule = rules(edit.index, edit.path);
    const allowed = edit.kind === 'value' ? rule?.editValue : rule?.rename;
    if (allowed === null) setEditing(edit);
  };

  /** Removes a field or item; on the document itself, asks to delete the document. */
  const removeAtPlace = ({ index, path }: DocumentPlace): void => {
    const id = entries[index]?.id;
    if (path.length === 0) {
      if (id && !tabOff && editable.delete === null) deleteDocument(id);
      return;
    }
    if (rules(index, path)?.remove === null) change(index, (document) => removeAt(document, path));
  };

  const isTaken = ({ index, path }: DocumentPlace, name: string): boolean => {
    const document = entries[index]?.shown;
    return document?.type === 'document' && hasField(document, path, name);
  };

  async function save(selected: DocumentDraft[]): Promise<void> {
    setSaving(true);
    let saved = 0;
    let lastUndoId: string | undefined;
    try {
      for (const draft of selected) {
        try {
          const { outcome, undoId } = await window.burrowly.edit.updateDocument({
            connectionId: tab.connectionId,
            database: tab.database,
            collection: draft.collection,
            original: literalText(draft.original),
            edited: literalText(draft.edited),
          });
          if (outcome === 'saved' || outcome === 'unchanged') {
            remove(tab.id, [draft.key]);
            saved += 1;
            lastUndoId = undoId;
          } else {
            update(tab.id, draft.key, { problem: { kind: outcome } });
          }
        } catch (error: unknown) {
          update(tab.id, draft.key, { problem: { kind: 'failed', message: errorMessage(error) } });
        }
      }
    } finally {
      setSaving(false);
    }
    if (saved > 0) {
      if (saved === 1) onNotice('edit.saved', lastUndoId);
      else onNotice('edit.savedMany');
      const collections = new Set(selected.map((draft) => draft.collection));
      for (const collection of collections) {
        for (const queryKey of resultsQueryKeys({ ...tab, collection })) {
          void queryClient.invalidateQueries({ queryKey });
        }
      }
    }
  }

  const saveDocument = (index: number): void => {
    const draft = entries[index]?.draft;
    if (draft && !saving) void save([draft]);
  };
  const discardDocument = (index: number): void => {
    const key = entries[index]?.key;
    if (key) remove(tab.id, [key]);
  };

  /**
   * The edit groups of a place's context menu (the document itself has path
   * []): the field, the staged changes, then the document. Add field is always
   * offered: on a value that holds no fields it adds next to it. `inline`
   * false leaves out what needs an editor in the row (the JSON view);
   * `rename` false leaves out Rename (the table).
   */
  const actionsFor = (
    { index, path }: DocumentPlace,
    { inline = true, rename = true }: { inline?: boolean; rename?: boolean } = {},
  ): MenuItem[] => {
    const entry = entries[index];
    if (!entry) return [];
    // Viewing needs no write: it is offered on read-only tabs too.
    const view: MenuItem = {
      label: t('view.document.open'),
      onSelect: () => viewDocument(entry.original, entry.id),
    };
    if (tabOff) return [view];
    const rule = rules(index, path);
    const last = path.at(-1);
    const parent = path.slice(0, -1);
    const parentRule =
      path.length > 0 && typeof last === 'string' ? rules(index, parent) : undefined;
    const addHere = rule?.addField !== undefined;
    const field: MenuItem[] = [
      ...(inline
        ? item('edit.inline.editValue', rule?.editValue, () =>
            startEdit({ index, path, kind: 'value' }),
          )
        : []),
      ...(inline && rename
        ? item('edit.inline.rename', rule?.rename, () => startEdit({ index, path, kind: 'name' }))
        : []),
      ...(addHere
        ? item('edit.inline.addField', rule?.addField, () =>
            setAdding({ index, path, kind: 'field' }),
          )
        : item('edit.inline.addField', parentRule?.addField, () =>
            setAdding({ index, path: parent, kind: 'field' }),
          )),
      ...item('edit.inline.addItem', rule?.addItem, () => setAdding({ index, path, kind: 'item' })),
      ...item(
        typeof last === 'number' ? 'edit.inline.removeItem' : 'edit.inline.removeField',
        rule?.remove,
        () => removeAtPlace({ index, path }),
      ),
    ];
    const staged: MenuItem[] = entry.draft
      ? [
          { label: t('edit.inline.save'), onSelect: () => saveDocument(index), disabled: saving },
          { label: t('edit.inline.discard'), onSelect: () => discardDocument(index) },
        ]
      : [];
    const documentReason: MessageKey | null =
      editable.editDocument ??
      (entry.id ? null : 'edit.off.noId') ??
      (entry.draft ? 'edit.off.unsaved' : null);
    const { id } = entry;
    const cloneReason: MessageKey | null = editable.insert ?? (id ? null : 'edit.off.noId');
    const deleteReason: MessageKey | null = editable.delete ?? (id ? null : 'edit.off.noId');
    const whole: MenuItem[] = [
      view,
      ...item('edit.document.open', documentReason, () => id && editDocument(id)),
      ...item('edit.clone.open', cloneReason, () => id && cloneDocument(id)),
      ...item('edit.delete.open', deleteReason, () => id && deleteDocument(id)).map((entry) => ({
        ...entry,
        destructive: true,
      })),
    ];
    return menuGroups(field, staged, whole);
  };

  return {
    shown,
    drafts,
    editingKey: editing ? rowKeyOf(editing.index, editing.path) : null,
    saving,
    editing,
    adding,
    actionsFor,
    startEdit,
    cancelEdit: () => setEditing(null),
    commitValue: (value: BsonValue) => {
      if (!editing) return;
      const { index, path } = editing;
      change(index, (document) => setValueAt(document, path, value));
      setEditing(null);
    },
    commitName: (name: string) => {
      if (!editing) return;
      const { index, path } = editing;
      change(index, (document) => renameAt(document, path, name));
      setEditing(null);
    },
    remove: removeAtPlace,
    isTaken,
    finishAdd: (name: string, value: BsonValue) => {
      if (!adding) return;
      const { index, path, kind } = adding;
      change(index, (document) =>
        kind === 'field'
          ? addField(document, path, name, value)
          : appendItem(document, path, value),
      );
      setAdding(null);
    },
    cancelAdd: () => setAdding(null),
    isChanged: ({ index, path }: DocumentPlace) =>
      entries[index]?.changed.has(pathKey(path)) ?? false,
    isEdited: (index: number) => entries[index]?.draft !== undefined,
    saveDocument,
    saveAll: () => void save(drafts),
    discardAll: () =>
      remove(
        tab.id,
        drafts.map((draft) => draft.key),
      ),
    discard: (key: string) => remove(tab.id, [key]),
  };
}

export type InlineEditing = ReturnType<typeof useInlineEditing>;
