// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Whether a key press asks for the context menu: the Menu key, or Shift+F10.
 * Chromium does not turn these into a `contextmenu` event on macOS.
 */
export function isContextMenuKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

/** Opens an element's context menu from the keyboard, next to the element. */
export function openContextMenu(element: HTMLElement): void {
  const box = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: box.left + Math.min(24, box.width / 2),
      clientY: box.bottom,
    }),
  );
}
