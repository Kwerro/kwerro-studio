// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { GridfsPieceError, decodeGridfsPiece, encodeGridfsPiece, imageType } from './gridfs-pieces';

/** ASCII text as bytes (core has no TextEncoder in its types). */
const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

describe('GridFS pieces', () => {
  it('reads back what it writes, empty data included', () => {
    const data = new Uint8Array([0, 1, 2, 250, 255]);
    expect(decodeGridfsPiece(encodeGridfsPiece(7, data))).toEqual({ n: 7, data });
    expect(decodeGridfsPiece(encodeGridfsPiece(0, new Uint8Array()))).toEqual({
      n: 0,
      data: new Uint8Array(),
    });
  });

  it('refuses anything not in exactly its layout', () => {
    const good = encodeGridfsPiece(1, new Uint8Array([9, 9]));
    const changed = (at: number, value: number) => {
      const copy = good.slice();
      copy[at] = value;
      return copy;
    };
    const broken = [
      good.slice(0, -1), // short
      changed(0, good[0]! + 1), // length that does not match
      changed(4, 0x12), // n as an Int64
      changed(5, 0x6d), // another field name
      changed(10, 0x80), // a negative n
      changed(21, 0x04), // a UUID subtype
      changed(good.length - 1, 1), // no terminator
    ];
    for (const bytes of broken) expect(() => decodeGridfsPiece(bytes)).toThrow(GridfsPieceError);
    expect(() => encodeGridfsPiece(-1, new Uint8Array())).toThrow(RangeError);
  });

  it('knows images by their first bytes, never SVG', () => {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0];
    expect(imageType(new Uint8Array(png))).toBe('image/png');
    expect(imageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageType(ascii('GIF89a...'))).toBe('image/gif');
    expect(imageType(ascii('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(imageType(ascii('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeUndefined();
  });
});
