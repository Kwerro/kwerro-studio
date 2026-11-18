// SPDX-License-Identifier: GPL-3.0-or-later

import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '@burrowly/ui';
import { t } from '../i18n';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  clampSidebarWidth,
  largestSidebarWidth,
  useSidebarWidth,
} from './sidebar-width';

const STEP = 16;
const PAGE = 80;

/**
 * The sidebar's right edge, dragged to make it wider or narrower. A WAI-ARIA
 * window splitter: the arrow keys move it by a step, Page Up and Down by
 * five, Home and End to the narrowest and widest; a double-click puts it
 * back to its width at first.
 */
export function SidebarSplitter() {
  const width = useSidebarWidth((state) => state.width);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);
  const set = (next: number) =>
    useSidebarWidth.setState({ width: clampSidebarWidth(next, window.innerWidth) });

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startWidth: width };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start) set(start.startWidth + event.clientX - start.startX);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = {
      ArrowLeft: width - STEP,
      ArrowRight: width + STEP,
      PageUp: width - PAGE,
      PageDown: width + PAGE,
      Home: MIN_SIDEBAR_WIDTH,
      End: largestSidebarWidth(window.innerWidth),
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    set(next);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('sidebar.resize')}
      aria-valuemin={MIN_SIDEBAR_WIDTH}
      aria-valuemax={largestSidebarWidth(window.innerWidth)}
      aria-valuenow={width}
      tabIndex={0}
      title={t('sidebar.resizeHint')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => set(DEFAULT_SIDEBAR_WIDTH)}
      onKeyDown={onKeyDown}
      className={cn(
        // Over the sidebar's border, a little wider than it so it is easy to catch.
        'absolute top-0 -right-1 z-10 h-full w-2 cursor-col-resize touch-none',
        'hover:bg-border focus-visible:bg-border',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
      )}
      data-testid="sidebar-splitter"
    />
  );
}
