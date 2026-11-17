// SPDX-License-Identifier: GPL-3.0-or-later

import type { GroupColor } from './tab-groups';

/**
 * Each colour's chip (with text that reads on it in both themes) and the
 * line under the group's tabs. Literal class names, so Tailwind keeps them.
 */
export const groupColorClasses: Record<GroupColor, { chip: string; line: string }> = {
  grey: { chip: 'bg-slate-600 text-white', line: 'bg-slate-600' },
  blue: { chip: 'bg-blue-600 text-white', line: 'bg-blue-600' },
  red: { chip: 'bg-red-600 text-white', line: 'bg-red-600' },
  yellow: { chip: 'bg-amber-400 text-black', line: 'bg-amber-400' },
  green: { chip: 'bg-green-700 text-white', line: 'bg-green-700' },
  pink: { chip: 'bg-pink-700 text-white', line: 'bg-pink-700' },
  purple: { chip: 'bg-purple-600 text-white', line: 'bg-purple-600' },
  cyan: { chip: 'bg-cyan-700 text-white', line: 'bg-cyan-700' },
  orange: { chip: 'bg-orange-700 text-white', line: 'bg-orange-700' },
};
