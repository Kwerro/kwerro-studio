// SPDX-License-Identifier: GPL-3.0-or-later

import { decodeUtf8 } from '../bson/utf8';

/*
 * Names in a dump directory, as mongodump writes them: file names are the
 * database and collection names, percent-escaped, with a space as `+`. A
 * name that comes from a file is untrusted, so reading is strict, and every
 * path Burrowly writes is built from an escaped name, which holds no
 * separator.
 */

declare const TextEncoder: new () => { encode: (text: string) => Uint8Array };

const UNRESERVED = /^[A-Za-z0-9\-_.~]$/;
const PERCENT = 0x25;
const PLUS = 0x2b;

/** Most file systems allow 255 bytes, and the longest ending is `.metadata.json.gz`. */
const MAX_FILE_NAME_BYTES = 255;
const LONGEST_ENDING = '.metadata.json.gz';

/** Windows cannot open these names, whatever their extension. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

const escapeByte = (byte: number) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;

/** A database or collection name as a file name, without its ending. */
export function encodeDumpName(name: string): string {
  // Decoding reads any escape, so this keeps the name and still opens on Windows.
  if (WINDOWS_DEVICE.test(name) || /^\.+$/.test(name)) {
    return `${escapeByte(name.charCodeAt(0))}${encodeDumpName(name.slice(1))}`;
  }
  let text = '';
  for (const char of name) {
    if (UNRESERVED.test(char)) text += char;
    else if (char === ' ') text += '+';
    else for (const byte of new TextEncoder().encode(char)) text += escapeByte(byte);
  }
  return text;
}

const hexValue = (unit: number) => {
  const digit = String.fromCharCode(unit);
  return /^[0-9a-fA-F]$/.test(digit) ? parseInt(digit, 16) : undefined;
};

/** The name a file name spells; undefined when its escapes or its UTF-8 are not valid. */
export function decodeDumpName(text: string): string | undefined {
  const bytes: number[] = [];
  const encoded = new TextEncoder().encode(text);
  for (let at = 0; at < encoded.length; at++) {
    const byte = encoded[at] ?? 0;
    if (byte === PLUS) {
      bytes.push(0x20);
    } else if (byte === PERCENT) {
      const high = hexValue(encoded[at + 1] ?? 0);
      const low = hexValue(encoded[at + 2] ?? 0);
      if (high === undefined || low === undefined) return undefined;
      bytes.push(high * 16 + low);
      at += 2;
    } else {
      bytes.push(byte);
    }
  }
  try {
    return decodeUtf8(new Uint8Array(bytes));
  } catch {
    return undefined;
  }
}

/** The files of one collection in a dump directory. */
export function dumpFileNames(collection: string, gzip: boolean) {
  const stem = encodeDumpName(collection);
  const ending = gzip ? '.gz' : '';
  return { data: `${stem}.bson${ending}`, metadata: `${stem}.metadata.json${ending}` };
}

export interface DumpFileName {
  kind: 'data' | 'metadata';
  gzip: boolean;
  /** The name without its ending, still escaped. */
  stem: string;
}

/** What a file in a dump directory holds; undefined for any other file. */
export function readDumpFileName(fileName: string): DumpFileName | undefined {
  const gzip = fileName.endsWith('.gz');
  const name = gzip ? fileName.slice(0, -'.gz'.length) : fileName;
  for (const [ending, kind] of [
    ['.metadata.json', 'metadata'],
    ['.bson', 'data'],
  ] as const) {
    if (name.endsWith(ending) && name.length > ending.length) {
      return { kind, gzip, stem: name.slice(0, -ending.length) };
    }
  }
  return undefined;
}

/** mongodump cuts a name too long for a file, and ends it with `$` and a hash. */
const CUT_NAME = /^(.*)%24[A-Za-z0-9_-]{27}$/;

/**
 * The collection a file holds. A cut name cannot be read back, so its
 * metadata names the collection, which is believed only if it begins as the
 * file name does.
 */
export function dumpCollectionName(stem: string, metadataName?: string): string | undefined {
  const kept = CUT_NAME.exec(stem)?.[1];
  if (kept && metadataName !== undefined && encodeDumpName(metadataName).startsWith(kept)) {
    return metadataName;
  }
  return decodeDumpName(stem);
}

export type DumpNameProblemCode = 'nameTooLong' | 'caseClash';

export interface DumpNameProblem {
  index: number;
  code: DumpNameProblemCode;
}

/**
 * What stops collections from having files of their own in one directory:
 * a name too long for a file, or one that differs from another only by
 * case, which macOS and Windows would write over. An archive has neither
 * problem.
 */
export function checkDumpDirectoryNames(collections: readonly string[]): DumpNameProblem[] {
  const seen = new Set<string>();
  const problems: DumpNameProblem[] = [];
  collections.forEach((collection, index) => {
    const stem = encodeDumpName(collection);
    if (stem.length + LONGEST_ENDING.length > MAX_FILE_NAME_BYTES) {
      problems.push({ index, code: 'nameTooLong' });
    }
    const folded = stem.toLowerCase();
    if (seen.has(folded)) problems.push({ index, code: 'caseClash' });
    seen.add(folded);
  });
  return problems;
}
