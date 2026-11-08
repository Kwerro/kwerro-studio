// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * A GridFS file's bytes cross between main and a data host as pieces: one
 * BSON document per chunk, `{ n: <int32>, data: <binary> }`, in exactly that
 * layout. Fixed, so the host needs no BSON library, and anything else is
 * refused rather than guessed at.
 */

/** The chunk size Burrowly writes: the GridFS default, 255 KiB. */
export const GRIDFS_CHUNK_SIZE = 255 * 1024;
/** The largest chunk Burrowly reads; the GridFS spec allows up to 16 MB documents. */
export const GRIDFS_MAX_CHUNK = 15 * 1024 * 1024;

// int32 length | 0x10 "n\0" int32 | 0x05 "data\0" int32 length, subtype 0 | bytes | 0x00
const HEAD = 4 + 1 + 2 + 4 + 1 + 5 + 4 + 1;

/** A piece not in the layout below: a host or main that sends one is not to be trusted. */
export class GridfsPieceError extends Error {
  constructor() {
    super('invalid GridFS piece');
    this.name = 'GridfsPieceError';
  }
}

export interface GridfsPiece {
  n: number;
  data: Uint8Array;
}

/** One piece as BSON. */
export function encodeGridfsPiece(n: number, data: Uint8Array): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0x7fff_ffff) throw new RangeError('Bad piece number.');
  if (data.length > GRIDFS_MAX_CHUNK) throw new RangeError('Piece too large.');
  const bytes = new Uint8Array(HEAD + data.length + 1);
  const view = new DataView(bytes.buffer);
  let at = 0;
  view.setInt32(at, bytes.length, true);
  at += 4;
  bytes[at++] = 0x10;
  bytes[at++] = 0x6e; // n
  bytes[at++] = 0;
  view.setInt32(at, n, true);
  at += 4;
  bytes[at++] = 0x05;
  bytes.set([0x64, 0x61, 0x74, 0x61, 0], at); // data\0
  at += 5;
  view.setInt32(at, data.length, true);
  at += 4;
  bytes[at++] = 0x00;
  bytes.set(data, at);
  at += data.length;
  bytes[at] = 0;
  return bytes;
}

/** Reads one piece, refusing anything not in exactly the layout above. */
export function decodeGridfsPiece(bytes: Uint8Array): GridfsPiece {
  const fail = () => new GridfsPieceError();
  if (bytes.length < HEAD + 1) throw fail();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getInt32(0, true) !== bytes.length) throw fail();
  if (bytes[4] !== 0x10 || bytes[5] !== 0x6e || bytes[6] !== 0) throw fail();
  const n = view.getInt32(7, true);
  if (n < 0) throw fail();
  const name = [0x64, 0x61, 0x74, 0x61, 0];
  if (bytes[11] !== 0x05 || name.some((byte, index) => bytes[12 + index] !== byte)) throw fail();
  const length = view.getInt32(17, true);
  if (bytes[21] !== 0x00 || length < 0 || HEAD + length + 1 !== bytes.length) throw fail();
  if (bytes[bytes.length - 1] !== 0) throw fail();
  return { n, data: bytes.subarray(HEAD, HEAD + length) };
}

/** The kinds of image a preview shows, by their first bytes; never by a content type. SVG is never one. */
export type PreviewImage = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export function imageType(bytes: Uint8Array): PreviewImage | undefined {
  const starts = (...prefix: number[]) => prefix.every((byte, index) => bytes[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (
    starts(0x47, 0x49, 0x46, 0x38) &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return undefined;
}
