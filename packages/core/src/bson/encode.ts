// SPDX-License-Identifier: GPL-3.0-or-later

import { base64ToBytes } from '../ejson/base64';
import type { BsonDocument, BsonValue } from '../ejson/value';
import { decimal128Bytes } from './decimal128';

/*
 * Writes the value model back to BSON. Numbers are exact text, so nothing
 * passes through JavaScript floating point, and every type is written as it
 * was read, including the deprecated ones the driver cannot write. A value
 * that BSON cannot hold is refused, never changed.
 */

declare const TextEncoder: new () => { encode: (text: string) => Uint8Array };

/** The server's limit for a stored document, with the room it keeps for its own use. */
const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024 + 16 * 1024;
const FIRST_SIZE = 1024;
const OBJECT_ID_LENGTH = 12;

export type BsonEncodeCode = 'bad-value' | 'bad-key' | 'too-large';

/** Why a document could not be written. Holds a code, and nothing from the document. */
export class BsonEncodeError extends Error {
  constructor(readonly code: BsonEncodeCode) {
    super(`cannot encode BSON: ${code}`);
    this.name = 'BsonEncodeError';
  }
}

const encoder = new TextEncoder();

class Writer {
  private bytes = new Uint8Array(FIRST_SIZE);
  private view = new DataView(this.bytes.buffer);
  length = 0;

  /** Makes room, and returns where the new bytes go. It may replace `bytes` and `view`. */
  private reserve(size: number): number {
    const at = this.length;
    const needed = at + size;
    if (needed > MAX_DOCUMENT_BYTES) throw new BsonEncodeError('too-large');
    if (needed > this.bytes.length) {
      const grown = new Uint8Array(
        Math.min(Math.max(needed, this.bytes.length * 2), MAX_DOCUMENT_BYTES),
      );
      grown.set(this.bytes.subarray(0, at));
      this.bytes = grown;
      this.view = new DataView(grown.buffer);
    }
    this.length = needed;
    return at;
  }

  byte(value: number): void {
    const at = this.reserve(1);
    this.bytes[at] = value;
  }

  int32(value: number): void {
    const at = this.reserve(4);
    this.view.setInt32(at, value, true);
  }

  uint32(value: number): void {
    const at = this.reserve(4);
    this.view.setUint32(at, value, true);
  }

  int64(value: bigint): void {
    if (BigInt.asIntN(64, value) !== value) throw new BsonEncodeError('bad-value');
    const at = this.reserve(8);
    this.view.setBigInt64(at, value, true);
  }

  double(value: number): void {
    const at = this.reserve(8);
    this.view.setFloat64(at, value, true);
  }

  raw(bytes: ArrayLike<number>): void {
    const at = this.reserve(bytes.length);
    this.bytes.set(bytes, at);
  }

  /** Writes a length over the four bytes at `at`, counted to the end so far. */
  closeLength(at: number): void {
    this.view.setInt32(at, this.length - at, true);
  }

  /** Leaves room for a length, and returns where. */
  openLength(): number {
    return this.reserve(4);
  }

  cstring(text: string, code: BsonEncodeCode): void {
    const bytes = encoder.encode(text);
    if (bytes.includes(0)) throw new BsonEncodeError(code);
    this.raw(bytes);
    this.byte(0);
  }

  string(text: string): void {
    const bytes = encoder.encode(text);
    this.int32(bytes.length + 1);
    this.raw(bytes);
    this.byte(0);
  }

  objectId(hex: string): void {
    if (!/^[0-9a-fA-F]{24}$/.test(hex)) throw new BsonEncodeError('bad-value');
    for (let at = 0; at < OBJECT_ID_LENGTH; at++) {
      this.byte(parseInt(hex.slice(at * 2, at * 2 + 2), 16));
    }
  }

  finish(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }
}

function integer(text: string): bigint {
  try {
    return BigInt(text);
  } catch {
    throw new BsonEncodeError('bad-value');
  }
}

function writeFields(writer: Writer, fields: readonly (readonly [string, BsonValue])[]): void {
  const start = writer.openLength();
  for (const [key, value] of fields) writeElement(writer, key, value);
  writer.byte(0);
  writer.closeLength(start);
}

function header(writer: Writer, type: number, key: string): void {
  writer.byte(type);
  writer.cstring(key, 'bad-key');
}

function writeBinary(writer: Writer, base64: string, subType: string): void {
  const bytes = base64ToBytes(base64);
  const type = parseInt(subType, 16);
  if (!Number.isInteger(type) || type < 0 || type > 0xff) throw new BsonEncodeError('bad-value');
  // The old binary subtype repeats its length inside the value.
  const old = type === 2;
  writer.int32(bytes.length + (old ? 4 : 0));
  writer.byte(type);
  if (old) writer.int32(bytes.length);
  writer.raw(bytes);
}

function writeElement(writer: Writer, key: string, value: BsonValue): void {
  switch (value.type) {
    case 'double':
      header(writer, 0x01, key);
      writer.double(Number(value.value));
      return;
    case 'string':
      header(writer, 0x02, key);
      writer.string(value.value);
      return;
    case 'document':
      header(writer, 0x03, key);
      writeFields(writer, value.fields);
      return;
    case 'array':
      header(writer, 0x04, key);
      writeFields(
        writer,
        value.items.map((item, at) => [String(at), item] as const),
      );
      return;
    case 'binary':
      header(writer, 0x05, key);
      writeBinary(writer, value.base64, value.subType);
      return;
    case 'undefined':
      header(writer, 0x06, key);
      return;
    case 'objectId':
      header(writer, 0x07, key);
      writer.objectId(value.hex);
      return;
    case 'boolean':
      header(writer, 0x08, key);
      writer.byte(value.value ? 1 : 0);
      return;
    case 'date':
      header(writer, 0x09, key);
      writer.int64(integer(value.ms));
      return;
    case 'null':
      header(writer, 0x0a, key);
      return;
    case 'regex':
      header(writer, 0x0b, key);
      writer.cstring(value.pattern, 'bad-value');
      writer.cstring(value.options, 'bad-value');
      return;
    case 'dbPointer':
      if (value.id.type !== 'objectId') throw new BsonEncodeError('bad-value');
      header(writer, 0x0c, key);
      writer.string(value.ref);
      writer.objectId(value.id.hex);
      return;
    case 'code': {
      if (value.scope === undefined) {
        header(writer, 0x0d, key);
        writer.string(value.code);
        return;
      }
      if (value.scope.type !== 'document') throw new BsonEncodeError('bad-value');
      header(writer, 0x0f, key);
      const start = writer.openLength();
      writer.string(value.code);
      writeFields(writer, value.scope.fields);
      writer.closeLength(start);
      return;
    }
    case 'symbol':
      header(writer, 0x0e, key);
      writer.string(value.value);
      return;
    case 'int32': {
      const number = integer(value.value);
      if (BigInt.asIntN(32, number) !== number) throw new BsonEncodeError('bad-value');
      header(writer, 0x10, key);
      writer.int32(Number(number));
      return;
    }
    case 'timestamp':
      header(writer, 0x11, key);
      writer.uint32(value.i);
      writer.uint32(value.t);
      return;
    case 'int64':
      header(writer, 0x12, key);
      writer.int64(integer(value.value));
      return;
    case 'decimal128': {
      const bytes = decimal128Bytes(value.value);
      if (!bytes) throw new BsonEncodeError('bad-value');
      header(writer, 0x13, key);
      writer.raw(bytes);
      return;
    }
    case 'maxKey':
      header(writer, 0x7f, key);
      return;
    case 'minKey':
      header(writer, 0xff, key);
  }
}

/** A document as BSON bytes. Throws `BsonEncodeError` for what BSON cannot hold. */
export function encodeBsonDocument(document: BsonDocument): Uint8Array {
  const writer = new Writer();
  writeFields(writer, document.fields);
  return writer.finish();
}
