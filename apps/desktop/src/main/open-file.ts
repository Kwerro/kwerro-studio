// SPDX-License-Identifier: GPL-3.0-or-later

import { homedir } from 'node:os';
import { join } from 'node:path';
import type { OpenDialogOptions } from 'electron';
import type { FilePurpose, RestoreForm } from '@burrowly/shared';

/** Options for the native Open dialog of an import. */
export function importDialogOptions(): OpenDialogOptions {
  return {
    title: 'Import documents',
    buttonLabel: 'Choose',
    properties: ['openFile'],
    filters: [
      { name: 'JSON, CSV or BSON', extensions: ['json', 'jsonl', 'ndjson', 'csv', 'tsv', 'bson'] },
      { name: 'All files', extensions: ['*'] },
    ],
  };
}

/** Options for the native Open dialog of a GridFS upload: any one file. */
export function gridfsUploadDialogOptions(): OpenDialogOptions {
  return { title: 'Upload a file', buttonLabel: 'Upload', properties: ['openFile'] };
}

/** Options for the native Open dialog of a restore: an archive file, or a dump folder. */
export function restoreDialogOptions(form: RestoreForm): OpenDialogOptions {
  if (form === 'directory') {
    return { title: 'Restore a dump folder', buttonLabel: 'Choose', properties: ['openDirectory'] };
  }
  return {
    title: 'Restore a dump archive',
    buttonLabel: 'Choose',
    properties: ['openFile'],
    filters: [
      { name: 'Dump archives', extensions: ['archive', 'gz', 'agz'] },
      { name: 'All files', extensions: ['*'] },
    ],
  };
}

/**
 * Options for the native Open dialog, per purpose. The renderer only names
 * the purpose; it never chooses the folder, title or filters.
 */
export function openFileDialogOptions(
  purpose: FilePurpose,
  home: string = homedir(),
): OpenDialogOptions {
  const properties: OpenDialogOptions['properties'] = ['openFile', 'showHiddenFiles'];
  switch (purpose) {
    case 'tlsCaFile':
      return {
        title: 'Choose a CA certificate',
        properties,
        filters: [
          { name: 'Certificates', extensions: ['pem', 'crt', 'cer'] },
          { name: 'All files', extensions: ['*'] },
        ],
      };
    case 'tlsCertificateKeyFile':
      return {
        title: 'Choose a client certificate and key',
        properties,
        filters: [
          { name: 'PEM files', extensions: ['pem'] },
          { name: 'All files', extensions: ['*'] },
        ],
      };
    case 'sshPrivateKey':
      // Keys usually have no extension, so no filter; start where they live.
      return { title: 'Choose an SSH private key', properties, defaultPath: join(home, '.ssh') };
  }
}
