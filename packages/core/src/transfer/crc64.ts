// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * The checksum of a dump archive: CRC-64 with the ECMA polynomial, reflected
 * and inverted (also called CRC-64/XZ). Kept as two 32-bit halves, because
 * BigInt would cost more than the rest of reading the file. Eight bytes go
 * through at a time, one table for each.
 */

const POLYNOMIAL_HIGH = 0xc96c5795;
const POLYNOMIAL_LOW = 0xd7870f42;
const TABLES = 8;
const TABLE_SIZE = 256;

function buildTables(): { high: Uint32Array; low: Uint32Array } {
  const high = new Uint32Array(TABLES * TABLE_SIZE);
  const low = new Uint32Array(TABLES * TABLE_SIZE);
  for (let byte = 0; byte < TABLE_SIZE; byte++) {
    let h = 0;
    let l = byte;
    for (let bit = 0; bit < 8; bit++) {
      const carry = l & 1;
      l = (l >>> 1) | (h << 31);
      h >>>= 1;
      if (carry) {
        h ^= POLYNOMIAL_HIGH;
        l ^= POLYNOMIAL_LOW;
      }
    }
    high[byte] = h;
    low[byte] = l;
  }
  for (let at = TABLE_SIZE; at < high.length; at++) {
    const h = high[at - TABLE_SIZE] ?? 0;
    const l = low[at - TABLE_SIZE] ?? 0;
    const first = l & 0xff;
    high[at] = (h >>> 8) ^ (high[first] ?? 0);
    low[at] = ((l >>> 8) | (h << 24)) ^ (low[first] ?? 0);
  }
  return { high, low };
}

const tables = buildTables();

/** A running checksum: bytes may arrive in any pieces. */
export class Crc64 {
  private high = 0xffffffff;
  private low = 0xffffffff;

  update(bytes: Uint8Array): void {
    const { high: tableHigh, low: tableLow } = tables;
    let h = this.high;
    let l = this.low;
    let at = 0;
    const whole = bytes.length - (bytes.length % TABLES);
    for (; at < whole; at += TABLES) {
      const a =
        l ^
        ((bytes[at] ?? 0) |
          ((bytes[at + 1] ?? 0) << 8) |
          ((bytes[at + 2] ?? 0) << 16) |
          ((bytes[at + 3] ?? 0) << 24));
      const b =
        h ^
        ((bytes[at + 4] ?? 0) |
          ((bytes[at + 5] ?? 0) << 8) |
          ((bytes[at + 6] ?? 0) << 16) |
          ((bytes[at + 7] ?? 0) << 24));
      const i7 = 7 * TABLE_SIZE + (a & 0xff);
      const i6 = 6 * TABLE_SIZE + ((a >>> 8) & 0xff);
      const i5 = 5 * TABLE_SIZE + ((a >>> 16) & 0xff);
      const i4 = 4 * TABLE_SIZE + (a >>> 24);
      const i3 = 3 * TABLE_SIZE + (b & 0xff);
      const i2 = 2 * TABLE_SIZE + ((b >>> 8) & 0xff);
      const i1 = TABLE_SIZE + ((b >>> 16) & 0xff);
      const i0 = b >>> 24;
      h =
        (tableHigh[i7] ?? 0) ^
        (tableHigh[i6] ?? 0) ^
        (tableHigh[i5] ?? 0) ^
        (tableHigh[i4] ?? 0) ^
        (tableHigh[i3] ?? 0) ^
        (tableHigh[i2] ?? 0) ^
        (tableHigh[i1] ?? 0) ^
        (tableHigh[i0] ?? 0);
      l =
        (tableLow[i7] ?? 0) ^
        (tableLow[i6] ?? 0) ^
        (tableLow[i5] ?? 0) ^
        (tableLow[i4] ?? 0) ^
        (tableLow[i3] ?? 0) ^
        (tableLow[i2] ?? 0) ^
        (tableLow[i1] ?? 0) ^
        (tableLow[i0] ?? 0);
    }
    for (; at < bytes.length; at++) {
      const index = (l ^ (bytes[at] ?? 0)) & 0xff;
      l = ((l >>> 8) | (h << 24)) ^ (tableLow[index] ?? 0);
      h = (h >>> 8) ^ (tableHigh[index] ?? 0);
    }
    this.high = h;
    this.low = l;
  }

  /** The checksum so far, as the signed Int64 an archive stores, in text. */
  value(): string {
    const high = BigInt(~this.high >>> 0);
    const low = BigInt(~this.low >>> 0);
    return String(BigInt.asIntN(64, (high << 32n) | low));
  }
}
