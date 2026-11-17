// SPDX-License-Identifier: GPL-3.0-or-later

import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * What a view of a page of results leaves behind when another view takes its
 * place: where it was scrolled to, and the tree's expanded rows. It is kept
 * by the page's documents (the array the query cache hands out), so a switch
 * from Table to JSON and back finds the table as it was, and a new page or a
 * new query starts fresh. Nothing is kept once the page is gone.
 */
const memory = new WeakMap<object, Map<string, unknown>>();

function slotsOf(page: object): Map<string, unknown> {
  let slots = memory.get(page);
  if (!slots) {
    slots = new Map();
    memory.set(page, slots);
  }
  return slots;
}

/** State that outlives the view: read back when the view shows the same page again. */
export function useViewMemory<T>(
  page: object,
  slot: string,
  initial: () => T,
): [T, (next: T | ((current: T) => T)) => void] {
  const [state, setState] = useState(() => (slotsOf(page).get(slot) as T | undefined) ?? initial());
  const set = (next: T | ((current: T) => T)): void => {
    setState((current) => {
      const value = typeof next === 'function' ? (next as (current: T) => T)(current) : next;
      slotsOf(page).set(slot, value);
      return value;
    });
  };
  return [state, set];
}

export interface ScrollPosition {
  top: number;
  left: number;
}

/**
 * Keeps an element's scroll position for the page and view, and returns where
 * the view was left. A virtualizer must start there (`initialOffset`): on
 * mount it scrolls to its own offset, which would undo the position put back
 * here before the first paint.
 */
export function useRememberedScroll(
  ref: RefObject<HTMLElement | null>,
  page: object,
  slot: string,
): ScrollPosition {
  const [initial] = useState(
    () =>
      (slotsOf(page).get(`${slot}:scroll`) as ScrollPosition | undefined) ?? { top: 0, left: 0 },
  );
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const key = `${slot}:scroll`;
    const slots = slotsOf(page);
    const saved = slots.get(key) as ScrollPosition | undefined;
    if (saved) {
      element.scrollTop = saved.top;
      element.scrollLeft = saved.left;
    }
    const onScroll = (): void => {
      slots.set(key, { top: element.scrollTop, left: element.scrollLeft });
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => element.removeEventListener('scroll', onScroll);
  }, [ref, page, slot]);
  return initial;
}
