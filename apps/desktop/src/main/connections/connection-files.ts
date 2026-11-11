// SPDX-License-Identifier: GPL-3.0-or-later

import { chmod, readFile, stat, writeFile } from 'node:fs/promises';
import type { OpenDialogOptions, SaveDialogOptions } from 'electron';
import { freeConnectionName, readConnectionFile, writeConnectionFile } from '@burrowly/core';
import {
  CONNECTION_FILE_MAX_BYTES,
  type ConnectionExportRequest,
  type ConnectionExportResponse,
  type ConnectionFileFormat,
  type ConnectionImportResponse,
} from '@burrowly/shared';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import type { ConnectionStore } from './connection-store';

export interface ConnectionFilesOptions {
  store: Pick<ConnectionStore, 'list' | 'save' | 'getWithSecrets'>;
  /** The native Save dialog for a format; null when cancelled. */
  chooseTarget: (format: ConnectionFileFormat) => Promise<string | null>;
  /** The native Open dialog; null when cancelled. */
  chooseSource: () => Promise<string | null>;
  logger: Logger;
  now?: () => Date;
}

const fileNames: Record<ConnectionFileFormat, string> = {
  burrowly: 'burrowly-connections.json',
  compass: 'compass-connections.json',
  uris: 'connections.txt',
};

/** The Save dialog of a connection export: a file name and filter per format. */
export function connectionExportDialogOptions(
  format: ConnectionFileFormat,
  directory: string,
): SaveDialogOptions {
  const text = format === 'uris';
  return {
    title: 'Export connections',
    buttonLabel: 'Export',
    defaultPath: `${directory}/${fileNames[format]}`,
    filters: [
      text
        ? { name: 'Connection strings', extensions: ['txt'] }
        : { name: 'JSON', extensions: ['json'] },
    ],
  };
}

/** The Open dialog of a connection import: any of the three formats. */
export function connectionImportDialogOptions(): OpenDialogOptions {
  return {
    title: 'Import connections',
    buttonLabel: 'Import',
    properties: ['openFile'],
    filters: [
      { name: 'Burrowly or Compass JSON, connection strings', extensions: ['json', 'txt'] },
      { name: 'All files', extensions: ['*'] },
    ],
  };
}

/**
 * Exports saved connections to a file and imports them from one. Main picks
 * the files; the renderer never names a path. Secrets are decrypted only
 * for an export that asks for them, and are never logged.
 */
export class ConnectionFiles {
  private readonly now: () => Date;

  constructor(private readonly options: ConnectionFilesOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async export({
    ids,
    format,
    includeSecrets,
  }: ConnectionExportRequest): Promise<ConnectionExportResponse> {
    const connections = [];
    for (const id of new Set(ids)) {
      const found = await this.options.store.getWithSecrets(id);
      if (found) connections.push(includeSecrets ? found : { ...found, secrets: {} });
    }
    if (connections.length === 0) {
      throw new UserFacingError('NOT_FOUND', 'These connections no longer exist.');
    }
    const path = await this.options.chooseTarget(format);
    if (path === null) return { path: null, count: 0, lossy: 0 };
    const { text, lossy } = writeConnectionFile(connections, format, {
      includeSecrets,
      now: this.now(),
    });
    // Only the user may read it: it names servers, and may hold passwords.
    await writeFile(path, text, { encoding: 'utf8', mode: 0o600 });
    // The mode above applies only to a new file; one being replaced is narrowed too.
    await chmod(path, 0o600);
    this.options.logger.info('connections.exported', {
      format,
      count: connections.length,
      secrets: includeSecrets,
    });
    return { path, count: connections.length, lossy };
  }

  async import(): Promise<ConnectionImportResponse> {
    const path = await this.options.chooseSource();
    const none = { format: null, imported: 0, withoutSecrets: 0, renamed: 0, skipped: [] };
    if (path === null) return { path: null, ...none };
    const info = await stat(path);
    if (info.size > CONNECTION_FILE_MAX_BYTES) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This file is too large for connections (4 MB at most).',
      );
    }
    const read = readConnectionFile(await readFile(path, 'utf8'));
    const taken = new Set(
      (await this.options.store.list()).connections.map(({ profile }) => profile.name),
    );
    let imported = 0;
    let renamed = 0;
    for (const { draft, secrets } of read.entries) {
      const name = freeConnectionName(draft.name, taken);
      taken.add(name);
      await this.options.store.save({ profile: { ...draft, name }, secrets });
      imported += 1;
      if (name !== draft.name) renamed += 1;
    }
    this.options.logger.info('connections.imported', {
      format: read.format ?? 'unknown',
      imported,
      skipped: read.skipped.length,
    });
    return {
      path,
      format: read.format,
      imported,
      withoutSecrets: read.withoutSecrets,
      renamed,
      skipped: read.skipped,
    };
  }
}
