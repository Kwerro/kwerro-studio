// SPDX-License-Identifier: GPL-3.0-or-later

import type { ExportField, ExportRequest, SchemaField } from '@burrowly/shared';

/** No query: a pipeline export reads its pipeline, and main does not use these. */
export const NO_QUERY: ExportRequest['query'] = { filter: '', projection: '', skip: 0, limit: 0 };

/** One field in the export dialog: where it comes from, and what happens to it. */
export interface FieldRow {
  source: string;
  target: string;
  included: boolean;
}

const isInside = (path: string, parent: string) => path.startsWith(`${parent}.`);

/**
 * The fields a mapping can name, from a sample: the deepest paths, because a
 * field and one inside it cannot both move. What lies in an array stays with
 * the array, as a path cannot reach into one.
 */
export function fieldRows(fields: readonly SchemaField[]): FieldRow[] {
  const arrays = fields.filter(({ types }) => types[0]?.type === 'array').map(({ path }) => path);
  const paths = fields
    .map(({ path }) => path)
    .filter((path) => !arrays.some((array) => isInside(path, array)));
  return paths
    .filter((path) => !paths.some((other) => isInside(other, path)))
    .map((path) => ({ source: path, target: path, included: true }));
}

/**
 * What to send for the rows as they are now; undefined when nothing changed,
 * so that a BSON export stays byte for byte. Moved rows are all listed, as
 * the order is what changed. Otherwise only the changed ones are, and the
 * rest keep their place.
 */
export function exportFields(
  rows: readonly FieldRow[],
  original: readonly FieldRow[],
): ExportField[] | undefined {
  const reordered = rows.some(({ source }, at) => original[at]?.source !== source);
  const changed = rows.filter(({ source, target, included }) => !included || target !== source);
  const chosen = reordered ? rows : changed;
  if (chosen.length === 0) return undefined;
  return chosen.map(({ source, target, included }) => ({
    source,
    target: included ? target : null,
  }));
}

/** The row moved one place up or down; the same rows at either end. */
export function moved(rows: readonly FieldRow[], at: number, by: -1 | 1): FieldRow[] {
  const next = [...rows];
  const [row] = next.splice(at, 1);
  if (!row || at + by < 0 || at + by >= rows.length) return [...rows];
  next.splice(at + by, 0, row);
  return next;
}
