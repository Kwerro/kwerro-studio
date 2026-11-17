// SPDX-License-Identifier: GPL-3.0-or-later

import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '@burrowly/ui';
import { t } from '../i18n';

/** The editor never gets smaller than about three lines. */
const MIN_EDITOR_HEIGHT = 66;
/** Room left below the editor for the results, at the most. */
const MIN_RESULTS_HEIGHT = 160;
const STEP = 20;
const PAGE = 100;

/**
 * A bar to drag between an editor (found by its `data-query-editor` label,
 * above the bar) and what is below it, setting the editor's height. A
 * WAI-ARIA window splitter: the arrow keys move it by a line, Page Up and
 * Down by five, Home and End to the smallest and largest; a double-click
 * gives the editor back its own height, grown with its text.
 */
export function EditorSplitter({
  editorLabel,
  height,
  onChange,
}: {
  /** The `label` of the QueryEditor being sized. */
  editorLabel: string;
  height: number | null;
  onChange: (height: number | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startY: number; startHeight: number } | null>(null);

  const editor = (): HTMLElement | null =>
    ref.current?.parentElement?.querySelector<HTMLElement>(
      `[data-query-editor="${CSS.escape(editorLabel)}"]`,
    ) ?? null;
  /** The tallest the editor may be: the panel, less room for the results. */
  const largest = (): number => {
    const panel = ref.current?.closest<HTMLElement>('[role="tabpanel"]');
    const top = editor()?.getBoundingClientRect().top ?? 0;
    const bottom = panel?.getBoundingClientRect().bottom ?? window.innerHeight;
    return Math.max(MIN_EDITOR_HEIGHT, Math.round(bottom - top - MIN_RESULTS_HEIGHT));
  };
  const clamp = (value: number): number =>
    Math.round(Math.min(largest(), Math.max(MIN_EDITOR_HEIGHT, value)));
  const current = (): number => height ?? editor()?.getBoundingClientRect().height ?? 0;

  // What a screen reader announces: the height now, and how tall it may get. Both are read
  // from the layout after each render, so they are written to the element, not kept in state.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.setAttribute('aria-valuenow', String(Math.round(current())));
    element.setAttribute('aria-valuemax', String(largest()));
  });

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startY: event.clientY, startHeight: current() };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    onChange(clamp(start.startHeight + event.clientY - start.startY));
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, () => number> = {
      ArrowUp: () => current() - STEP,
      ArrowDown: () => current() + STEP,
      PageUp: () => current() - PAGE,
      PageDown: () => current() + PAGE,
      Home: () => MIN_EDITOR_HEIGHT,
      End: () => largest(),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    onChange(clamp(move()));
  };

  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('query.resizeScript')}
      aria-valuemin={MIN_EDITOR_HEIGHT}
      tabIndex={0}
      title={t('query.resizeScriptHint')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => onChange(null)}
      onKeyDown={onKeyDown}
      className={cn(
        'group flex h-2 shrink-0 cursor-row-resize touch-none items-center justify-center',
        'border-b border-border hover:bg-hover',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
      )}
      data-testid="script-splitter"
    >
      <span
        aria-hidden
        className="h-0.5 w-10 rounded-full bg-border group-hover:bg-muted group-focus-visible:bg-muted"
      />
    </div>
  );
}
