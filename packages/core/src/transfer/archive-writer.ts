// SPDX-License-Identifier: GPL-3.0-or-later

import { ARCHIVE_MARK } from './archive-reader';
import { Crc64 } from './crc64';

declare const TextEncoder: new () => { encode: (text: string) => Uint8Array };

const ARCHIVE_VERSION = '0.1';
const STRING = 0x02;
const BOOLEAN = 0x08;
const INT32 = 0x10;
const INT64 = 0x12;

const TERMINATOR = new Uint8Array([0xff, 0xff, 0xff, 0xff]);

type HeaderValue = string | boolean | { int32: number } | { int64: string };

/** The few value types an archive's own headers use. */
function encodeHeader(fields: [string, HeaderValue][]): Uint8Array {
  const encoder = new TextEncoder();
  const parts: number[] = [0, 0, 0, 0];
  const cString = (text: string) => parts.push(...encoder.encode(text), 0);
  const int32 = (value: number) =>
    parts.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
  for (const [name, value] of fields) {
    if (typeof value === 'string') {
      const bytes = encoder.encode(value);
      parts.push(STRING);
      cString(name);
      int32(bytes.length + 1);
      for (const byte of bytes) parts.push(byte);
      parts.push(0);
    } else if (typeof value === 'boolean') {
      parts.push(BOOLEAN);
      cString(name);
      parts.push(value ? 1 : 0);
    } else if ('int32' in value) {
      parts.push(INT32);
      cString(name);
      int32(value.int32);
    } else {
      parts.push(INT64);
      cString(name);
      const bits = BigInt.asUintN(64, BigInt(value.int64));
      int32(Number(bits & 0xffffffffn));
      int32(Number(bits >> 32n));
    }
  }
  parts.push(0);
  const bytes = new Uint8Array(parts);
  new DataView(bytes.buffer).setInt32(0, bytes.length, true);
  return bytes;
}

function joined(...parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

const CONCURRENT_COLLECTIONS = 1;

/**
 * Writes the mongodump archive format, one collection after another. Call
 * `start`, then `collection` for each, `endCollections`, then for each
 * `begin`, `document` for each document and `end`. Every call returns bytes
 * to write next, and `document` returns the bytes it was given.
 */
export class ArchiveWriter {
  private db = '';
  private name = '';
  private crc = new Crc64();

  start(serverVersion: string, toolVersion: string): Uint8Array {
    return joined(
      new Uint8Array(ARCHIVE_MARK),
      encodeHeader([
        ['concurrent_collections', { int32: CONCURRENT_COLLECTIONS }],
        ['version', ARCHIVE_VERSION],
        ['server_version', serverVersion],
        ['tool_version', toolVersion],
      ]),
    );
  }

  /** One collection's metadata, from `dumpMetadataText`. */
  collection(db: string, collection: string, metadata: string, type: string): Uint8Array {
    return encodeHeader([
      ['db', db],
      ['collection', collection],
      ['metadata', metadata],
      ['size', { int32: 0 }],
      ['type', type],
    ]);
  }

  endCollections(): Uint8Array {
    return TERMINATOR;
  }

  begin(db: string, collection: string): Uint8Array {
    this.db = db;
    this.name = collection;
    this.crc = new Crc64();
    return this.sectionHeader(false, '0');
  }

  document(bytes: Uint8Array): Uint8Array {
    this.crc.update(bytes);
    return bytes;
  }

  end(): Uint8Array {
    return joined(TERMINATOR, this.sectionHeader(true, this.crc.value()), TERMINATOR);
  }

  private sectionHeader(ended: boolean, crc: string): Uint8Array {
    return encodeHeader([
      ['db', this.db],
      ['collection', this.name],
      ['EOF', ended],
      ['CRC', { int64: crc }],
    ]);
  }
}
