// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  toJsonLines,
  type BsonValue,
  type EJsonMode,
  type JsonLine,
  type JsonTokenKind,
} from '@burrowly/core';
import { cn } from '@burrowly/ui';
import { t } from '../i18n';

const LINE_HEIGHT = 20;
const INDENT_PX = 16;

type Row = { kind: 'header'; number: number } | { kind: 'line'; line: JsonLine };

const tokenClasses: Record<JsonTokenKind, string> = {
  key: 'text-primary',
  string: 'text-success',
  number: 'text-accent',
  literal: 'text-warning',
  punctuation: 'text-muted',
};

/**
 * Documents as pretty-printed Extended JSON. Virtualized by line rather than
 * by document, so one huge document scrolls as smoothly as many small ones.
 */
export function JsonView({
  documents,
  firstNumber,
  mode,
}: {
  documents: BsonValue[];
  /** 1-based number of the first document, shown in each document's header. */
  firstNumber: number;
  mode: EJsonMode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(
    () =>
      documents.flatMap((document, index): Row[] => [
        { kind: 'header', number: firstNumber + index },
        ...toJsonLines(document, mode).map((line): Row => ({ kind: 'line', line })),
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
          return (
            <div
              key={item.key}
              className={cn(
                'absolute top-0 left-0 flex w-max min-w-full items-center px-4 whitespace-pre',
                row.kind === 'header' && 'border-t border-border font-sans text-[11px] text-muted',
              )}
              style={{ height: LINE_HEIGHT, transform: `translateY(${item.start}px)` }}
            >
              {row.kind === 'header' ? (
                t('json.document', { number: row.number.toLocaleString('en') })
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
        })}
      </div>
    </div>
  );
}
