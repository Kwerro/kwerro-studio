// SPDX-License-Identifier: GPL-3.0-or-later

import type { ReactNode } from 'react';
import { DropdownMenu } from 'radix-ui';
import { cn } from './cn';

export interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  destructive?: boolean;
}

export interface MenuProps {
  /** The button that opens the menu; must accept a ref (e.g. `Button`). */
  trigger: ReactNode;
  items: MenuItem[];
}

export function Menu({ trigger, items }: MenuProps) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-40 rounded-md border border-border bg-surface p-1 text-sm text-text shadow-lg"
        >
          {items.map((item) => (
            <DropdownMenu.Item
              key={item.label}
              disabled={item.disabled}
              onSelect={item.onSelect}
              className={cn(
                'cursor-default rounded px-2 py-1.5 outline-none data-highlighted:bg-hover',
                'data-disabled:opacity-50',
                item.destructive && 'text-danger',
              )}
            >
              {item.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
