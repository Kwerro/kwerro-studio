// SPDX-License-Identifier: GPL-3.0-or-later

import type { MouseEvent } from 'react';
import { cn } from '@kwerro/ui';

/**
 * A document's tick box in the tree and table. It never takes focus from a
 * click, so the grid's or tree's keys keep working; Shift-click ticks a range.
 * Assistive technology hears the row's `aria-selected` instead, and ticks it
 * from the keyboard: the box stays out of the row's name.
 */
export function SelectBox({
  checked,
  mixed = false,
  label,
  onToggle,
  className,
}: {
  checked: boolean;
  /** Some but not all: shown as a dash. */
  mixed?: boolean;
  label: string;
  onToggle: (range: boolean) => void;
  className?: string;
}) {
  return (
    <input
      type="checkbox"
      tabIndex={-1}
      aria-hidden
      title={label}
      checked={checked}
      ref={(element) => {
        if (element) element.indeterminate = mixed;
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event: MouseEvent<HTMLInputElement>) => {
        event.stopPropagation();
        onToggle(event.shiftKey);
      }}
      // The click above does the work; React wants a handler for a controlled box.
      onChange={() => undefined}
      className={cn('size-3.5 shrink-0 cursor-pointer accent-primary', className)}
    />
  );
}
