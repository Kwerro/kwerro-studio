// SPDX-License-Identifier: GPL-3.0-or-later

import { useRef, type ReactNode } from 'react';
import { AlertDialog as AlertPrimitive, Dialog as DialogPrimitive } from 'radix-ui';
import { Button } from './button';
import { cn } from './cn';

const overlay = 'fixed inset-0 z-40 bg-overlay';
const panel = cn(
  'fixed top-1/2 left-1/2 z-50 flex max-h-[90vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col',
  'rounded-lg border border-border bg-surface text-text shadow-xl focus:outline-none',
);

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  /** Pinned below the scrolling body. */
  footer?: ReactNode;
  /** `lg` suits forms with several sections. */
  size?: 'md' | 'lg';
  className?: string;
  children: ReactNode;
}

const widths = { md: 'max-w-lg', lg: 'max-w-3xl' } as const;

/**
 * Returns focus to where it was when the dialog opened. Radix does this only
 * for dialogs opened by a Trigger; ours are opened from menus and keys, and
 * keyboard users must not be left on the page body when they close.
 */
function useFocusReturn() {
  const previous = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      previous.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    onCloseAutoFocus: (event: Event) => {
      const element = previous.current;
      previous.current = null;
      if (element?.isConnected) {
        event.preventDefault();
        element.focus();
      }
    },
  };
}

/**
 * Escape inside an element marked `data-claims-escape="true"` (an editor's open search bar)
 * is that element's, and leaves the dialog open.
 */
function keepClaimedEscape(event: KeyboardEvent): void {
  const target = event.target;
  if (target instanceof Element && target.closest('[data-claims-escape="true"]')) {
    event.preventDefault();
  }
}

/** A modal dialog with a title, a scrolling body and an optional footer. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  footer,
  size = 'md',
  className,
  children,
}: DialogProps) {
  const focusReturn = useFocusReturn();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={overlay} />
        <DialogPrimitive.Content
          {...focusReturn}
          onEscapeKeyDown={keepClaimedEscape}
          className={cn(panel, widths[size], className)}
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          <div className="border-b border-border px-5 py-4">
            <DialogPrimitive.Title className="text-base font-semibold">
              {title}
            </DialogPrimitive.Title>
            {description && (
              <DialogPrimitive.Description className="mt-1 text-sm text-muted">
                {description}
              </DialogPrimitive.Description>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && (
            <div className="flex items-center gap-2 border-t border-border px-5 py-3">{footer}</div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  destructive?: boolean;
}

/** Asks for confirmation; focus starts on Cancel so Enter never confirms by accident. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  destructive = false,
}: ConfirmDialogProps) {
  const focusReturn = useFocusReturn();
  return (
    <AlertPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertPrimitive.Portal>
        <AlertPrimitive.Overlay className={overlay} />
        <AlertPrimitive.Content {...focusReturn} className={cn(panel, 'max-w-md gap-3 p-5')}>
          <AlertPrimitive.Title className="text-base font-semibold">{title}</AlertPrimitive.Title>
          <AlertPrimitive.Description className="text-sm text-muted">
            {description}
          </AlertPrimitive.Description>
          <div className="mt-2 flex justify-end gap-2">
            <AlertPrimitive.Cancel asChild>
              <Button variant="secondary">{cancelLabel}</Button>
            </AlertPrimitive.Cancel>
            <AlertPrimitive.Action asChild>
              <Button variant={destructive ? 'danger' : 'primary'} onClick={onConfirm}>
                {confirmLabel}
              </Button>
            </AlertPrimitive.Action>
          </div>
        </AlertPrimitive.Content>
      </AlertPrimitive.Portal>
    </AlertPrimitive.Root>
  );
}
