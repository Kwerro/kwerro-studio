// SPDX-License-Identifier: GPL-3.0-or-later

import { Fragment, type ReactElement, type ReactNode } from 'react';
import { ContextMenu as ContextMenuPrimitive, DropdownMenu } from 'radix-ui';
import { cn } from './cn';

export interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  destructive?: boolean;
  /** A second, quieter line: e.g. why the item is disabled. */
  hint?: string;
  /** Starts a new group: a divider is drawn before the item (never before the first). */
  separator?: boolean;
}

const separatorClass = 'my-1 h-px bg-border';

function ItemContent({ item }: { item: MenuItem }) {
  if (!item.hint) return item.label;
  return (
    <span className="flex max-w-72 flex-col">
      <span>{item.label}</span>
      <span className="text-xs text-muted">{item.hint}</span>
    </span>
  );
}

export interface MenuProps {
  /** The button that opens the menu; must accept a ref (e.g. `Button`). */
  trigger: ReactNode;
  items: MenuItem[];
}

const contentClass =
  'z-50 min-w-40 rounded-md border border-border bg-surface p-1 text-sm text-text shadow-lg';

const itemClass = (item: MenuItem) =>
  cn(
    'cursor-default rounded px-2 py-1.5 outline-none data-highlighted:bg-hover',
    'data-disabled:opacity-50',
    item.destructive && 'text-danger',
  );

export function Menu({ trigger, items }: MenuProps) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className={contentClass}>
          {items.map((item, index) => (
            <Fragment key={item.label}>
              {item.separator && index > 0 && <DropdownMenu.Separator className={separatorClass} />}
              <DropdownMenu.Item
                disabled={item.disabled}
                onSelect={item.onSelect}
                className={itemClass(item)}
              >
                <ItemContent item={item} />
              </DropdownMenu.Item>
            </Fragment>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export interface ContextMenuProps {
  /** The element the menu belongs to; it must accept a ref and event props. */
  children: ReactElement;
  items: MenuItem[];
}

/**
 * A menu for the element it wraps, opened by right-click. Callers that need
 * Shift+F10 and the Menu key on every platform dispatch a `contextmenu`
 * event on the element (see `openContextMenu` in context-menu-keys.ts).
 */
export function ContextMenu({ children, items }: ContextMenuProps) {
  return (
    <ContextMenuPrimitive.Root>
      <ContextMenuPrimitive.Trigger asChild>{children}</ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content className={contentClass}>
          {items.map((item, index) => (
            <Fragment key={item.label}>
              {item.separator && index > 0 && (
                <ContextMenuPrimitive.Separator className={separatorClass} />
              )}
              <ContextMenuPrimitive.Item
                disabled={item.disabled}
                onSelect={item.onSelect}
                className={itemClass(item)}
              >
                <ItemContent item={item} />
              </ContextMenuPrimitive.Item>
            </Fragment>
          ))}
        </ContextMenuPrimitive.Content>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
  );
}
