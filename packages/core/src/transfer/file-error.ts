// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonDecodeCode } from '../bson/decode';
import type { QueryErrorCode } from '../query/errors';

export type FileErrorCode = QueryErrorCode | BsonDecodeCode | 'invalidUtf8';

/** Where in a file something went wrong. Only numbers, never what the file holds. */
export interface FilePosition {
  /** Counts from 1, in file order. */
  document: number;
  /** JSON: counts from 1, with column in bytes from the start of the line. */
  line?: number;
  column?: number;
  /** BSON: the byte the document starts at. */
  offset?: number;
}

/**
 * Why a file, or one document in it, could not be read. Safe to log and to
 * show: it carries a code and a position, and none of the file's contents.
 */
export class FileFormatError extends Error {
  constructor(
    readonly code: FileErrorCode,
    readonly position: FilePosition,
  ) {
    super(`invalid file: ${code}`);
    this.name = 'FileFormatError';
  }
}
