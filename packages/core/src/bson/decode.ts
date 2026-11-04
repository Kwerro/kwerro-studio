// SPDX-License-Identifier: GPL-3.0-or-later

import { bytesToBase64 } from '../ejson/base64';
import type { BsonDocument, BsonValue } from '../ejson/value';
import { decimal128Text } from './decimal128';

/** Above the server's own nesting limit, and well within the call stack. */
const MAX_DEPTH = 200;
/** Shorter strings are nearly always ASCII, and quicker to read byte by byte. */
const SHORT_STRING = 32;
const OBJECT_ID_LENGTH = 12;

// The core has no platform types, but every place it runs has this one.
declare const TextDecoder: new (
  label: 'utf-8',
  options: { fatal: boolean; ignoreBOM: boolean },
) => { decode: (bytes: Uint8Array) => string };

const HEX = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'));
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export type BsonDecodeCode =
  'truncated' | 'bad-length' | 'bad-type' | 'bad-utf8' | 'bad-value' | 'too-deep';

/** Bytes that are not a valid BSON document. Holds a code only, never any of the bytes. */
export class BsonDecodeError extends Error {
  constructor(readonly code: BsonDecodeCode) {
    super(`invalid BSON: ${code}`);
    this.name = 'BsonDecodeError';
  }
}

class Reader {
  private readonly view: DataView;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** A document at `start` that must end by `limit`. Returns the value and where it ended. */
  document(start: number, limit: number, depth: number, array: boolean): [BsonValue, number] {
    if (depth > MAX_DEPTH) throw new BsonDecodeError('too-deep');
    this.need(start, 4, limit);
    const length = this.view.getInt32(start, true);
    if (length < 5 || length > limit - start) throw new BsonDecodeError('bad-length');
    const end = start + length;
    if (this.view.getUint8(end - 1) !== 0) throw new BsonDecodeError('bad-length');

    const fields: [string, BsonValue][] = [];
    let at = start + 4;
    while (at < end - 1) {
      const type = this.view.getUint8(at);
      const [key, afterKey] = this.cstring(at + 1, end - 1);
      const [value, next] = this.element(type, afterKey, end - 1, depth);
      fields.push([key, value]);
      at = next;
    }
    if (at !== end - 1) throw new BsonDecodeError('bad-length');
    const value: BsonValue = array
      ? { type: 'array', items: fields.map(([, item]) => item) }
      : { type: 'document', fields };
    return [value, end];
  }

  private need(at: number, length: number, limit: number): void {
    if (length > limit - at) throw new BsonDecodeError('truncated');
  }

  private text(start: number, end: number): string {
    if (end - start <= SHORT_STRING) {
      let text = '';
      let at = start;
      for (; at < end; at++) {
        const byte = this.view.getUint8(at);
        if (byte >= 0x80) break;
        text += String.fromCharCode(byte);
      }
      if (at === end) return text;
    }
    try {
      return utf8.decode(this.bytes.subarray(start, end));
    } catch {
      throw new BsonDecodeError('bad-utf8');
    }
  }

  private cstring(start: number, limit: number): [string, number] {
    const end = this.bytes.indexOf(0, start);
    if (end < 0 || end >= limit) throw new BsonDecodeError('truncated');
    return [this.text(start, end), end + 1];
  }

  private string(start: number, limit: number): [string, number] {
    this.need(start, 4, limit);
    const length = this.view.getInt32(start, true);
    if (length < 1 || length > limit - start - 4) throw new BsonDecodeError('bad-length');
    const end = start + 4 + length;
    if (this.view.getUint8(end - 1) !== 0) throw new BsonDecodeError('bad-length');
    return [this.text(start + 4, end - 1), end];
  }

  private objectId(start: number, limit: number): string {
    this.need(start, OBJECT_ID_LENGTH, limit);
    let hex = '';
    for (let at = start; at < start + OBJECT_ID_LENGTH; at++) {
      hex += HEX[this.view.getUint8(at)] ?? '';
    }
    return hex;
  }

  private binary(start: number, limit: number): [BsonValue, number] {
    this.need(start, 5, limit);
    const length = this.view.getInt32(start, true);
    if (length < 0 || length > limit - start - 5) throw new BsonDecodeError('bad-length');
    const subType = this.view.getUint8(start + 4);
    let from = start + 5;
    const end = from + length;
    // The old binary subtype repeats its length inside the value.
    if (subType === 2) {
      if (length < 4 || this.view.getInt32(from, true) !== length - 4) {
        throw new BsonDecodeError('bad-length');
      }
      from += 4;
    }
    const base64 = bytesToBase64(this.bytes.subarray(from, end));
    return [{ type: 'binary', base64, subType: HEX[subType] ?? '00' }, end];
  }

  private codeWithScope(start: number, limit: number, depth: number): [BsonValue, number] {
    this.need(start, 4, limit);
    const length = this.view.getInt32(start, true);
    if (length < 14 || length > limit - start) throw new BsonDecodeError('bad-length');
    const end = start + length;
    const [code, afterCode] = this.string(start + 4, end);
    const [scope, after] = this.document(afterCode, end, depth + 1, false);
    if (after !== end) throw new BsonDecodeError('bad-length');
    return [{ type: 'code', code, scope }, end];
  }

  private element(type: number, at: number, limit: number, depth: number): [BsonValue, number] {
    switch (type) {
      case 0x01:
        this.need(at, 8, limit);
        return [{ type: 'double', value: doubleText(this.view.getFloat64(at, true)) }, at + 8];
      case 0x02: {
        const [value, next] = this.string(at, limit);
        return [{ type: 'string', value }, next];
      }
      case 0x03:
        return this.document(at, limit, depth + 1, false);
      case 0x04:
        return this.document(at, limit, depth + 1, true);
      case 0x05:
        return this.binary(at, limit);
      case 0x06:
        return [{ type: 'undefined' }, at];
      case 0x07:
        return [{ type: 'objectId', hex: this.objectId(at, limit) }, at + OBJECT_ID_LENGTH];
      case 0x08: {
        this.need(at, 1, limit);
        const byte = this.view.getUint8(at);
        if (byte > 1) throw new BsonDecodeError('bad-value');
        return [{ type: 'boolean', value: byte === 1 }, at + 1];
      }
      case 0x09:
        this.need(at, 8, limit);
        return [{ type: 'date', ms: String(this.view.getBigInt64(at, true)) }, at + 8];
      case 0x0a:
        return [{ type: 'null' }, at];
      case 0x0b: {
        const [pattern, afterPattern] = this.cstring(at, limit);
        const [options, next] = this.cstring(afterPattern, limit);
        return [{ type: 'regex', pattern, options }, next];
      }
      case 0x0c: {
        const [ref, afterRef] = this.string(at, limit);
        const id: BsonValue = { type: 'objectId', hex: this.objectId(afterRef, limit) };
        return [{ type: 'dbPointer', ref, id }, afterRef + OBJECT_ID_LENGTH];
      }
      case 0x0d: {
        const [code, next] = this.string(at, limit);
        return [{ type: 'code', code }, next];
      }
      case 0x0e: {
        const [value, next] = this.string(at, limit);
        return [{ type: 'symbol', value }, next];
      }
      case 0x0f:
        return this.codeWithScope(at, limit, depth);
      case 0x10:
        this.need(at, 4, limit);
        return [{ type: 'int32', value: String(this.view.getInt32(at, true)) }, at + 4];
      case 0x11: {
        this.need(at, 8, limit);
        const i = this.view.getUint32(at, true);
        const t = this.view.getUint32(at + 4, true);
        return [{ type: 'timestamp', t, i }, at + 8];
      }
      case 0x12:
        this.need(at, 8, limit);
        return [{ type: 'int64', value: String(this.view.getBigInt64(at, true)) }, at + 8];
      case 0x13:
        this.need(at, 16, limit);
        return [{ type: 'decimal128', value: decimal128Text(this.view, at) }, at + 16];
      case 0x7f:
        return [{ type: 'maxKey' }, at];
      case 0xff:
        return [{ type: 'minKey' }, at];
      default:
        throw new BsonDecodeError('bad-type');
    }
  }
}

/** Canonical text of a double: "1.0", "-0.0", "1.5", "1e+300", "NaN", "Infinity". */
function doubleText(value: number): string {
  if (Object.is(value, -0)) return '-0.0';
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

/**
 * Reads one BSON document exactly: fields in stored order, every type as
 * stored, even those the driver changes. Every length is checked against
 * its parent before it is used, so bad bytes throw a `BsonDecodeError` and
 * never read past the end.
 */
export function decodeBsonDocument(bytes: Uint8Array): BsonDocument {
  const [value, end] = new Reader(bytes).document(0, bytes.length, 0, false);
  if (end !== bytes.length) throw new BsonDecodeError('bad-length');
  return value as BsonDocument;
}
