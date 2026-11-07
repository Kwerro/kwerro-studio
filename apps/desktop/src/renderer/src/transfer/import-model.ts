// SPDX-License-Identifier: GPL-3.0-or-later

import { checkFieldPaths } from '@burrowly/core';
import type {
  CsvValueType,
  DataPosition,
  ImportColumn,
  ImportInspectResponse,
  JobInfo,
  JobReport,
} from '@burrowly/shared';
import type { FieldRow } from '../browse/export-fields';
import { formatCount } from '../format';
import { t, type MessageKey } from '../i18n';

/** One column of a CSV file in the import dialog, and what it becomes. */
export interface ColumnRow {
  column: number;
  name: string;
  target: string;
  type: CsvValueType;
  included: boolean;
}

type CsvInspection = NonNullable<ImportInspectResponse['csv']>;

export function columnRows({ columns }: CsvInspection): ColumnRow[] {
  return columns.map(({ name, type }, column) => ({
    column,
    name,
    target: name,
    type,
    included: true,
  }));
}

/** What to send for the rows: a column left out is skipped. */
export function importColumns(rows: readonly ColumnRow[]): ImportColumn[] {
  return rows
    .filter(({ included }) => included)
    .map(({ column, target, type }) => ({ column, target, type }));
}

const isInside = (path: string, parent: string) => path.startsWith(`${parent}.`);

/**
 * The fields a mapping can name, from those a file's first documents have:
 * the deepest, because a field and one inside it cannot both move, and a
 * field may be a document in one place and a value in another.
 */
export function pathRows(paths: readonly string[]): FieldRow[] {
  return paths
    .filter((path) => !paths.some((other) => isInside(other, path)))
    .map((path) => ({ source: path, target: path, included: true }));
}

/** The rows whose names cannot be fields of one document, by their place in the list. */
export function clashingRows(rows: readonly { target: string; included: boolean }[]): Set<number> {
  const paths = rows.map(({ target, included }) => (included ? target : null));
  return new Set(checkFieldPaths(paths).map(({ index }) => index));
}

/** Whether the mapping gives documents no `_id` of their own, as far as the file's start shows. */
export function lacksId(rows: readonly { target: string; included: boolean }[]): boolean {
  return (
    rows.length > 0 &&
    !rows.some(({ target, included }) => included && (target === '_id' || isInside(target, '_id')))
  );
}

export const isFinished = ({ state }: JobInfo) => state !== 'running' && state !== 'cancelling';

/** How far a job has read, from 0 to 100; null while its size is not known. */
export function jobPercent({ bytes, totalBytes }: JobInfo): number | null {
  if (!totalBytes) return null;
  return Math.min(100, Math.floor((bytes / totalBytes) * 100));
}

const FAULT_WORDS: Partial<Record<string, MessageKey>> = {
  duplicateKey: 'import.fault.duplicateKey',
  validation: 'import.fault.validation',
  unsupportedType: 'import.fault.unsupportedType',
  valueDoesNotFit: 'import.fault.valueDoesNotFit',
  wrongColumnCount: 'import.fault.wrongColumnCount',
  badQuote: 'import.fault.badQuote',
  fieldClash: 'import.fault.fieldClash',
};

/** Words for a fault's code, when there are any; the code itself is shown otherwise. */
export const faultWords = (code: string): MessageKey | undefined => FAULT_WORDS[code];

/** The sentence that says how a finished job ended. */
export function outcomeKey({ kind, state }: JobInfo, report: JobReport): MessageKey {
  if (kind === 'check') {
    if (state === 'cancelled') return 'import.outcome.checkCancelled';
    return report.failed > 0 ? 'import.outcome.checkFaults' : 'import.outcome.checkClean';
  }
  if (state === 'cancelled') return 'import.outcome.cancelled';
  if (state === 'failed') return 'import.outcome.failed';
  return report.failed > 0 ? 'import.outcome.partly' : 'import.outcome.done';
}

/** Where a fault is: a document's place, and its line when the file has lines. */
export function place({ document, line }: DataPosition): string {
  return line === undefined
    ? t('import.fault.document', { document: formatCount(document) })
    : t('import.fault.line', { document: formatCount(document), line: formatCount(line) });
}
