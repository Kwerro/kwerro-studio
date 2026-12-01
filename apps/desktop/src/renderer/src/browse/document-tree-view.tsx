// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { BsonValue, EJsonMode } from '@kwerro/core';
import { ContextMenu, cn, isContextMenuKey, openContextMenu, type MenuItem } from '@kwerro/ui';
import { formatCount } from '../format';
import { CopyDocumentButton } from './copy-document-button';
import { copyMenu, menuGroups } from './copy-menu';
import { t } from '../i18n';
import { documentIndexOf, flattenDocuments, type ValueRow } from './document-rows';
import { useTreeNavigation } from './use-tree-navigation';
import { ValueText } from './value-display';
import { useRememberedScroll, useViewMemory } from './view-memory';
import { typeLabel } from './value-text';
import type { RowSelection } from './row-selection';
import { SelectBox } from './select-box';

const ROW_HEIGHT = 26;
const INDENT_PX = 16;

const isExpandable = (row: ValueRow): boolean => row.expandable;
const isExpanded = (row: ValueRow): boolean => row.expanded;

/** In-place editing of the tree's rows; each call names the row and its document's position. */
export interface TreeEditing {
  /** The context menu of a row; empty for none. */
  actions: (row: ValueRow, index: number) => MenuItem[];
  /** The editor shown instead of a row's value or name while it is edited. */
  editorFor: (row: ValueRow, index: number) => { kind: 'value' | 'name'; node: ReactNode } | null;
  /** F2, Enter on a value, or a double-click. */
  edit: (row: ValueRow, index: number) => void;
  /** The Delete key. */
  remove: (row: ValueRow, index: number) => void;
  /** Ctrl/Cmd+S: saves the document of the row. */
  save: (index: number) => void;
  /** The row's value differs from the saved document. */
  isChanged: (row: ValueRow, index: number) => boolean;
  /** The document has unsaved changes. */
  isEdited: (index: number) => boolean;
  /** The key of the row being edited; focus returns to it when the editor closes. */
  editingKey: string | null;
}

/** An inline editor's control: its clicks are its own, not the row's. */
const isTypingTarget = (element: HTMLElement): boolean =>
  element.closest('input, textarea, select, button, [contenteditable="true"], .monaco-editor') !==
  null;

function Label({ row }: { row: ValueRow }) {
  const { label } = row;
  if (label.kind === 'document') {
    return (
      <span className="font-sans text-muted">
        {t('json.document', { number: formatCount(label.number) })}
      </span>
    );
  }
  if (label.kind === 'index') return <span className="text-muted">[{label.index}]</span>;
  return <span className="text-primary">{label.name}</span>;
}

/**
 * Documents as an expandable tree with key, value and type columns. Each
 * page starts with documents open one level; the tab remounts this view for
 * a new page, so expansion never carries over to other documents.
 */
export function DocumentTreeView({
  documents,
  firstNumber,
  editing,
  selection,
  jsonMode = 'relaxed',
  memoryKey = documents,
}: {
  /** A tick box on each document's row, to act on several documents; absent for none. */
  selection?: RowSelection;
  /**
   * The fetched page this view shows, which keeps its scroll (and the tree's expanded rows)
   * across a switch of view. Staged edits change `documents` but not this. Default: `documents`.
   */
  memoryKey?: object;

  documents: BsonValue[];
  firstNumber: number;
  /** Absent when nothing can be changed here. */
  editing?: TreeEditing;
  /** How Copy value as JSON and Copy document write Extended JSON. */
  jsonMode?: EJsonMode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // Expanded rows and scroll outlive a switch to another view and back.
  const scrolled = useRememberedScroll(scrollRef, memoryKey, 'tree');
  const [toggled, setToggled] = useViewMemory<ReadonlySet<string>>(
    memoryKey,
    'tree:toggled',
    () => new Set(),
  );
  const rows = useMemo(
    () => flattenDocuments(documents, firstNumber, toggled),
    [documents, firstNumber, toggled],
  );

  const setExpanded = (row: ValueRow, expand: boolean): void => {
    if (!row.expandable || row.expanded === expand) return;
    setToggled((current) => {
      const next = new Set(current);
      if (next.has(row.key)) next.delete(row.key);
      else next.add(row.key);
      return next;
    });
  };
  const toggle = (row: ValueRow) => setExpanded(row, !row.expanded);

  const { virtualizer, tabbableKey, onKeyDown, setFocusedKey } = useTreeNavigation({
    rows,
    rowHeight: ROW_HEIGHT,
    scrollRef,
    initialOffset: scrolled.top,
    isExpandable,
    isExpanded,
    setExpanded,
    activate: toggle,
  });

  const editingKey = editing?.editingKey ?? null;
  const lastEditing = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastEditing.current;
    lastEditing.current = editingKey;
    if (previous && !editingKey) {
      scrollRef.current
        ?.querySelector<HTMLElement>(`[data-key="${CSS.escape(previous)}"]`)
        ?.focus();
    }
  });

  return (
    <div className="flex h-full flex-col bg-surface font-mono text-xs">
      <div
        aria-hidden
        className="grid shrink-0 grid-cols-[minmax(12rem,2fr)_3fr_7rem] gap-3 border-b border-border px-4 py-1.5 font-sans text-[11px] font-semibold tracking-wide text-muted uppercase"
      >
        <span>{t('tree.key')}</span>
        <span>{t('tree.value')}</span>
        <span>{t('tree.type')}</span>
      </div>
      <div
        ref={scrollRef}
        role="tree"
        aria-label={t('tree.label')}
        aria-multiselectable={selection ? true : undefined}
        onKeyDown={(event) => {
          const element = event.target as HTMLElement;
          // Keys typed into an editor (or anything else but a row) belong to it.
          if (element.getAttribute('role') !== 'treeitem') return;
          const row = rows.find((entry) => entry.key === element.dataset['key']);
          if (row && isContextMenuKey(event)) {
            event.preventDefault();
            openContextMenu(element);
            return;
          }
          if (selection && row?.depth === 0 && event.key === ' ' && event.shiftKey) {
            // Shift+Space ticks the document; Space alone still opens and closes it.
            event.preventDefault();
            selection.toggle(documentIndexOf(row.key), false);
            return;
          }
          if (editing && row) {
            const index = documentIndexOf(row.key);
            const save = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's';
            const editKey =
              event.key === 'F2' || (event.key === 'Enter' && !row.expandable && row.depth > 0);
            if (save || editKey || event.key === 'Delete') {
              event.preventDefault();
              if (save) editing.save(index);
              else if (editKey) editing.edit(row, index);
              else editing.remove(row, index);
              return;
            }
          }
          onKeyDown(event);
        }}
        className="min-h-0 flex-1 overflow-auto"
        data-testid="tree-view"
      >
        <div
          role="presentation"
          className="relative"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            const index = documentIndexOf(row.key);
            const editor = editing?.editorFor(row, index) ?? null;
            const changed = editing?.isChanged(row, index) ?? false;
            const edited = row.depth === 0 && (editing?.isEdited(index) ?? false);
            const element = (
              <div
                key={row.key}
                role="treeitem"
                data-key={row.key}
                tabIndex={row.key === tabbableKey ? 0 : -1}
                aria-level={row.depth + 1}
                aria-posinset={row.position}
                aria-setsize={row.setSize}
                aria-expanded={row.expandable ? row.expanded : undefined}
                {...(selection &&
                  row.depth === 0 && { 'aria-selected': selection.isSelected(index) })}
                onFocus={(event) => {
                  if (event.target === event.currentTarget) setFocusedKey(row.key);
                }}
                onClick={(event) => {
                  const target = event.target as HTMLElement;
                  // The arrow, the key and the value all toggle; an editor (or a dialog
                  // portalled from the row) does not.
                  if (event.currentTarget.contains(target) && !isTypingTarget(target)) toggle(row);
                }}
                onDoubleClick={() => {
                  if (editing && !row.expandable && row.depth > 0) editing.edit(row, index);
                }}
                style={{ height: item.size, transform: `translateY(${item.start}px)` }}
                className={cn(
                  'group absolute top-0 left-0 grid w-full grid-cols-[minmax(12rem,2fr)_3fr_7rem] items-center gap-3 px-4',
                  'cursor-default hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                  row.depth === 0 && 'border-t border-border',
                  (changed || edited) && 'bg-warning-soft',
                  row.depth === 0 && selection?.isSelected(index) && 'bg-primary-soft',
                  editor && 'z-10',
                )}
              >
                <span
                  className="flex min-w-0 items-center gap-1"
                  style={{ paddingLeft: row.depth * INDENT_PX }}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'inline-flex w-3 shrink-0 justify-center text-[9px] text-muted transition-transform',
                      !row.expandable && 'invisible',
                      row.expanded && 'rotate-90',
                    )}
                  >
                    ▶
                  </span>
                  {selection && row.depth === 0 && (
                    <SelectBox
                      checked={selection.isSelected(index)}
                      label={t('select.document', {
                        number: formatCount(firstNumber + index),
                      })}
                      onToggle={(range) => selection.toggle(index, range)}
                    />
                  )}
                  {editor?.kind === 'name' ? (
                    editor.node
                  ) : (
                    <span className="truncate">
                      <Label row={row} />
                      {edited && (
                        <span className="ml-2 font-sans text-[10px] text-warning uppercase">
                          {t('edit.inline.edited')}
                        </span>
                      )}
                    </span>
                  )}
                </span>
                {editor?.kind === 'value' ? (
                  <span className="col-span-2 flex min-w-0">{editor.node}</span>
                ) : (
                  <>
                    <ValueText value={row.value} />
                    <span className="truncate font-sans text-muted">{typeLabel(row.value)}</span>
                  </>
                )}
                {row.depth === 0 && documents[index] && !editor && (
                  <CopyDocumentButton
                    document={documents[index]}
                    number={firstNumber + index}
                    mode={jsonMode}
                    className="absolute top-1/2 right-4 -translate-y-1/2"
                  />
                )}
              </div>
            );
            const items = menuGroups(
              copyMenu(documents[index], row.path, jsonMode),
              editing?.actions(row, index) ?? [],
            );
            return items.length === 0 ? (
              element
            ) : (
              <ContextMenu key={row.key} items={items}>
                {element}
              </ContextMenu>
            );
          })}
        </div>
      </div>
    </div>
  );
}
