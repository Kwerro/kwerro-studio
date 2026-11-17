// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  toJsonLines,
  type BsonValue,
  type EJsonMode,
  type JsonLine,
  type PathSegment,
} from '@burrowly/core';
import { ContextMenu, cn, type MenuItem } from '@burrowly/ui';
import { t } from '../i18n';
import { CopyDocumentButton } from './copy-document-button';
import { copyMenu, menuGroups } from './copy-menu';
import { tokenClasses } from './json-tokens';
import { useRememberedScroll } from './view-memory';

const LINE_HEIGHT = 20;
const INDENT_PX = 16;

type Row =
  | { kind: 'header'; number: number; index: number }
  | { kind: 'line'; line: JsonLine; index: number };

/**
 * Documents as pretty-printed Extended JSON. Virtualized by line rather than
 * by document, so one huge document scrolls as smoothly as many small ones.
 */
export function JsonView({
  documents,
  firstNumber,
  mode,
  actions,
  memoryKey = documents,
}: {
  /**
   * The fetched page this view shows, which keeps its scroll (and the tree's expanded rows)
   * across a switch of view. Staged edits change `documents` but not this. Default: `documents`.
   */
  memoryKey?: object;

  documents: BsonValue[];
  /** 1-based number of the first document, shown in each document's header. */
  firstNumber: number;
  mode: EJsonMode;
  /** The edit actions of a field (path) of a document (index), after the Copy items. */
  actions?: (index: number, path: PathSegment[]) => MenuItem[];
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolled = useRememberedScroll(scrollRef, memoryKey, 'json');
  const rows = useMemo(
    () =>
      documents.flatMap((document, index): Row[] => [
        { kind: 'header', number: firstNumber + index, index },
        ...toJsonLines(document, mode).map((line): Row => ({ kind: 'line', line, index })),
      ]),
    [documents, firstNumber, mode],
  );

  // The virtualizer hands out fresh functions on every render by design; the compiler skips this hook.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 30,
    initialOffset: scrolled.top,
  });

  return (
    <div
      ref={scrollRef}
      role="region"
      aria-label={t('json.label')}
      // Scrollable with the keyboard.
      tabIndex={0}
      className="h-full overflow-auto bg-surface font-mono text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
      data-testid="json-view"
    >
      <div className="relative min-w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          const header = row.kind === 'header' ? documents[row.index] : undefined;
          const element = (
            <div
              key={item.key}
              className={cn(
                'group absolute top-0 left-0 flex w-max min-w-full items-center gap-3 px-4 whitespace-pre',
                row.kind === 'header' && 'border-t border-border font-sans text-[11px] text-muted',
              )}
              style={{ height: LINE_HEIGHT, transform: `translateY(${item.start}px)` }}
            >
              {row.kind === 'header' ? (
                <>
                  {t('json.document', { number: row.number.toLocaleString('en') })}
                  {header && (
                    <CopyDocumentButton document={header} number={row.number} mode={mode} />
                  )}
                </>
              ) : (
                <span style={{ paddingLeft: row.line.depth * INDENT_PX }}>
                  {row.line.tokens.map((token, index) => (
                    <span key={index} className={tokenClasses[token.kind]}>
                      {token.text}
                    </span>
                  ))}
                </span>
              )}
            </div>
          );
          const path = row.kind === 'header' ? [] : row.line.path;
          if (!path) return element;
          return (
            <ContextMenu
              key={item.key}
              items={menuGroups(
                copyMenu(documents[row.index], path, mode),
                actions?.(row.index, path) ?? [],
              )}
            >
              {element}
            </ContextMenu>
          );
        })}
      </div>
    </div>
  );
}
