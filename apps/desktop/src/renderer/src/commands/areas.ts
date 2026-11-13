// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The window's areas, in the order F6 visits them: the sidebar, the tab strip
 * and the content. Each is marked with `data-area`; one not shown is skipped.
 */
export const AREAS = ['sidebar', 'tabs', 'content'] as const;
export type Area = (typeof AREAS)[number];

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The first match not inside an inert part, such as an open tab that is not showing. */
function firstLive(area: HTMLElement, selector: string): HTMLElement | null {
  for (const element of area.querySelectorAll<HTMLElement>(selector)) {
    if (!element.closest('[inert]')) return element;
  }
  return null;
}

/** Where focus lands in an area: its tree's or tab list's current item, else its first control. */
function focusTarget(area: HTMLElement): HTMLElement {
  return (
    firstLive(area, '[role="treeitem"][tabindex="0"]') ??
    firstLive(area, '[role="tab"][tabindex="0"]') ??
    firstLive(area, FOCUSABLE) ??
    area
  );
}

/** Moves focus to the next area (step 1) or the previous one (step -1). */
export function moveToArea(step: 1 | -1, root: ParentNode = document): void {
  const shown = AREAS.map((name) =>
    root.querySelector<HTMLElement>(`[data-area="${name}"]`),
  ).filter((area): area is HTMLElement => area !== null);
  if (shown.length === 0) return;
  const current = shown.findIndex((area) => area.contains(document.activeElement));
  const next =
    current < 0
      ? step === 1
        ? 0
        : shown.length - 1
      : (current + step + shown.length) % shown.length;
  focusTarget(shown[next]!).focus();
}
