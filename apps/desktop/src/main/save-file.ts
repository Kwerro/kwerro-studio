// SPDX-License-Identifier: GPL-3.0-or-later

import { join } from 'node:path';
import type { SaveDialogOptions } from 'electron';
import {
  CODE_FILES,
  type CodeLanguage,
  type DumpRequest,
  type ExportFormat,
} from '@burrowly/shared';

const formats: Record<ExportFormat, { name: string; extension: string }> = {
  json: { name: 'JSON', extension: 'json' },
  csv: { name: 'CSV', extension: 'csv' },
  bson: { name: 'BSON', extension: 'bson' },
};

/** A name as a file name: characters no file system allows become `_`. */
function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_');
  return safe || 'export';
}

/** A collection name as an export's file name. */
export function exportFileName(collection: string, format: ExportFormat): string {
  return `${safeFileName(collection)}.${formats[format].extension}`;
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

/** The name a dump is offered under: `shop.archive.gz`, or a folder `shop-dump`. */
export function dumpFileName({
  database,
  collection,
  form,
  gzip,
}: Pick<DumpRequest, 'database' | 'collection' | 'form' | 'gzip'>): string {
  const name = safeFileName(collection === null ? database : `${database}.${collection}`);
  return form === 'directory' ? `${name}-dump` : `${name}.archive${gzip ? '.gz' : ''}`;
}

/** Options for the native Save dialog of a dump. For a folder, the name is of a new one. */
export function dumpDialogOptions(request: DumpRequest, folder: string): SaveDialogOptions {
  return {
    title: 'Dump',
    buttonLabel: 'Dump',
    defaultPath: join(folder, dumpFileName(request)),
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  };
}

/** Options for the native Save dialog of a pipeline's code. */
export function codeDialogOptions(language: CodeLanguage, folder: string): SaveDialogOptions {
  const { name, fileName } = CODE_FILES[language];
  return {
    title: 'Save pipeline as code',
    buttonLabel: 'Save',
    defaultPath: join(folder, fileName),
    filters: [{ name, extensions: [fileName.slice(fileName.lastIndexOf('.') + 1)] }],
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  };
}

/**
 * Options for the native Save dialog of a GridFS download, offered under the
 * file's stored name (made safe), in the Downloads folder.
 */
export function gridfsDialogOptions(filename: string, folder: string): SaveDialogOptions {
  // A stored name may hold a path; only its last part is offered.
  const last = filename.split(/[\\/]/).pop() ?? '';
  return {
    title: 'Save file',
    buttonLabel: 'Save',
    defaultPath: join(folder, safeFileName(last) === 'export' ? 'file' : safeFileName(last)),
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  };
}

/** Options for the native Save dialog of a compare's differences (canonical Extended JSON). */
export function compareDialogOptions(name: string, folder: string): SaveDialogOptions {
  return {
    title: 'Export differences',
    buttonLabel: 'Export',
    defaultPath: join(folder, `${safeFileName(name)}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  };
}
