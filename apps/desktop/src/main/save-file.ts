// SPDX-License-Identifier: GPL-3.0-or-later

import { join } from 'node:path';
import type { SaveDialogOptions } from 'electron';
import type { ExportFormat } from '@burrowly/shared';

const formats: Record<ExportFormat, { name: string; extension: string }> = {
  json: { name: 'JSON', extension: 'json' },
  csv: { name: 'CSV', extension: 'csv' },
};

/** A collection name as a file name: characters no file system allows become `_`. */
export function exportFileName(collection: string, format: ExportFormat): string {
  // eslint-disable-next-line no-control-regex
  const safe = collection.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_');
  return `${safe || 'export'}.${formats[format].extension}`;
}

/**
 * Options for the native Save dialog of an export. The renderer only names
 * the collection and format; main picks the folder, name and filters.
 */
export function exportDialogOptions(
  collection: string,
  format: ExportFormat,
  folder: string,
): SaveDialogOptions {
  const { name, extension } = formats[format];
  return {
    title: 'Export documents',
    buttonLabel: 'Export',
    defaultPath: join(folder, exportFileName(collection, format)),
    filters: [{ name, extensions: [extension] }],
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  };
}
