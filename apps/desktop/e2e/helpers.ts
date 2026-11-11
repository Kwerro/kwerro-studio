// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, type Locator, type Page } from '@playwright/test';

/* Helpers the E2E specs share: editors, the keyboard, the tree and accessibility checks. */

/** A query editor by its label, once Monaco has loaded in it. */
export async function queryEditor(scope: Locator, label: string): Promise<Locator> {
  const editor = scope.locator(`[data-query-editor="${label}"]`);
  await expect(editor.locator('.monaco-editor')).toBeVisible();
  return editor;
}

/** Replaces an editor's text by typing, as a user would. */
export async function typeQuery(editor: Locator, text: string): Promise<void> {
  await editor.click();
  const page = editor.page();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type(text);
}

/** The text an editor shows (Monaco renders spaces as no-break spaces). */
export async function editorText(editor: Locator): Promise<string> {
  const text = await editor.locator('.view-lines').innerText();
  return text.replace(/\u00a0/g, ' ').trim();
}

/** Presses a button with the keyboard, wherever the window has scrolled it. */
export async function press(button: Locator, key = 'Enter'): Promise<void> {
  // A disabled control cannot take focus: Import, for one, waits for the connection's profile.
  await expect(button).toBeEnabled();
  await button.focus();
  await expect(button).toBeFocused();
  await button.press(key);
}

/** Roles that need a name for a screen reader to say what they are. */
export const NAMED_ROLES =
  'button|link|textbox|searchbox|combobox|checkbox|radio|switch|slider|spinbutton|tab|treeitem|option|menuitem|tree|listbox|grid|tablist|table|dialog|region|navigation';

/**
 * Burrowly's own accessibility checks, run on whatever the window shows:
 * - every control and named widget has a name (from the accessibility tree),
 * - ARIA references point at elements that exist, ids are unique,
 * - one main landmark, no positive tabindex, no image without alt text.
 * Returns the problems found, empty when there are none.
 */
export async function auditAccessibility(page: Page): Promise<string[]> {
  const problems: string[] = [];
  const tree = await page.locator('body').ariaSnapshot();
  const unnamed = new RegExp(`^\\s*- (${NAMED_ROLES})(?=$|:|\\s\\[)`);
  for (const line of tree.split('\n')) {
    const match = unnamed.exec(line);
    if (match) problems.push(`a ${match[1]} has no name: ${line.trim()}`);
  }
  problems.push(
    ...(await page.evaluate(() => {
      const found: string[] = [];
      const ids = new Map<string, number>();
      for (const element of document.querySelectorAll('[id]')) {
        ids.set(element.id, (ids.get(element.id) ?? 0) + 1);
      }
      for (const [id, count] of ids) if (count > 1) found.push(`id "${id}" is used ${count} times`);
      for (const attribute of [
        'aria-labelledby',
        'aria-describedby',
        'aria-controls',
        'aria-activedescendant',
        'aria-owns',
      ]) {
        for (const element of document.querySelectorAll(`[${attribute}]`)) {
          for (const id of (element.getAttribute(attribute) ?? '').split(/\s+/).filter(Boolean)) {
            if (!document.getElementById(id))
              found.push(`${attribute} points at a missing "${id}"`);
          }
        }
      }
      const mains = document.querySelectorAll('main, [role="main"]').length;
      if (mains !== 1) found.push(`${mains} main landmarks`);
      for (const element of document.querySelectorAll<HTMLElement>('[tabindex]')) {
        if (element.tabIndex > 0) found.push(`positive tabindex on a ${element.tagName}`);
      }
      for (const image of document.querySelectorAll('img:not([alt])')) {
        found.push(`an image has no alt text: ${image.getAttribute('src')?.slice(0, 40) ?? ''}`);
      }
      return found;
    })),
  );
  return problems;
}

/**
 * Walks focus with Tab and returns each stop that shows no focus ring: neither
 * it nor the label it sits in has an outline. Editors draw their own caret.
 */
export async function focusStopsWithoutRing(page: Page, stops: number): Promise<string[]> {
  const missing: string[] = [];
  for (let step = 0; step < stops; step += 1) {
    await page.keyboard.press('Tab');
    const problem = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      if (!active || active === document.body || active.closest('.monaco-editor')) return null;
      const ringed = (element: Element | null) => {
        if (!element) return false;
        const style = getComputedStyle(element);
        return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
      };
      if (ringed(active) || ringed(active.closest('label'))) return null;
      const name = active.getAttribute('aria-label') ?? active.textContent?.trim().slice(0, 30);
      return `${active.tagName.toLowerCase()}[role=${active.getAttribute('role') ?? ''}] "${name ?? ''}"`;
    });
    if (problem && !missing.includes(problem)) missing.push(problem);
  }
  return missing;
}

/**
 * Opens a tree row's context menu by the keyboard. A tab that has just opened can still take
 * focus (its editor mounts late), so focusing the row and opening its menu is tried again
 * until the menu shows.
 */
export async function openRowMenu(page: Page, row: Locator): Promise<void> {
  await expect(async () => {
    if ((await page.getByRole('menu').count()) > 0) await page.keyboard.press('Escape');
    await row.focus();
    await expect(row).toBeFocused({ timeout: 1_000 });
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menu')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

/** Connects by the keyboard and opens `database.collection` in a tab. */
export async function openByKeyboard(
  page: Page,
  connection: RegExp,
  database: string,
  name: string,
) {
  const tree = page.getByRole('tree', { name: 'Connections' });
  const row = tree.getByRole('treeitem', { name: connection });
  if ((await row.getAttribute('aria-expanded')) !== 'true') await press(row, 'ArrowRight');
  const item = tree.getByRole('treeitem', { name: new RegExp(`^${database}`) });
  await expect(item).toBeVisible();
  if ((await item.getAttribute('aria-expanded')) !== 'true') await press(item, 'ArrowRight');
  await press(tree.getByRole('treeitem', { name, exact: true }));
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { name: `${database}.${name}` })).toBeVisible();
  return panel;
}
