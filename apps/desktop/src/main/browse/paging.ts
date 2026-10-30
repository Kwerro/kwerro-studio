// SPDX-License-Identifier: GPL-3.0-or-later

import type { Sort } from '@burrowly/shared';

/**
 * The sort a page is fetched with. `_id` is added as a final tiebreaker:
 * documents with equal sort keys have no defined order, so without it skip
 * pagination could repeat some documents and never show others.
 */
export function pageSort(sort: Sort): Sort {
  return sort.some(([field]) => field === '_id') ? sort : [...sort, ['_id', 1]];
}
