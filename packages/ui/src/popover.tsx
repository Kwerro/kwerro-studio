// SPDX-License-Identifier: GPL-3.0-or-later

import type { ReactNode } from 'react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { cn } from './cn';

export interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The button that opens it; must accept a ref (e.g. `Button`). */
  trigger: ReactNode;
  /** Read by screen readers as the panel's name. */
  label: string;
  className?: string;
  children: ReactNode;
}

/** A panel that opens below its button and closes on Escape or a click outside. */
export function Popover({ open, onOpenChange, trigger, label, className, children }: PopoverProps) {
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          role="dialog"
          aria-label={label}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            'z-50 flex max-h-(--radix-popover-content-available-height) w-[min(32rem,calc(100vw-2rem))] flex-col',
            'rounded-md border border-border bg-surface text-sm text-text shadow-lg focus:outline-none',
            className,
          )}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
