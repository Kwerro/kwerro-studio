// SPDX-License-Identifier: GPL-3.0-or-later

import type { ConnectionColor } from '@burrowly/shared';

/** Swatch classes per connection color. Literal strings, so Tailwind can see them. */
export const colorSwatches: Record<ConnectionColor, string> = {
  none: 'border border-dashed border-muted bg-transparent',
  red: 'bg-red-500',
  orange: 'bg-orange-500',
  amber: 'bg-amber-400',
  lime: 'bg-lime-500',
  teal: 'bg-teal-500',
  sky: 'bg-sky-500',
  indigo: 'bg-indigo-500',
  violet: 'bg-violet-500',
  pink: 'bg-pink-500',
  slate: 'bg-slate-500',
};
