// SPDX-License-Identifier: GPL-3.0-or-later

const EXPONENT_BIAS = 6176;
const MAX_COEFFICIENT = 10n ** 34n - 1n;

function littleEndian(view: DataView, offset: number): bigint {
  return view.getBigUint64(offset, true);
}

/** A coefficient and exponent as text, by the rules of the Decimal128 string format. */
function decimalText(digits: string, exponent: number): string {
  const adjusted = exponent + digits.length - 1;
  if (exponent > 0 || adjusted < -6) {
    const fraction = digits.length > 1 ? `.${digits.slice(1)}` : '';
    return `${digits.charAt(0)}${fraction}E${adjusted < 0 ? '-' : '+'}${Math.abs(adjusted)}`;
  }
  if (exponent === 0) return digits;
  const padded = digits.padStart(1 - exponent, '0');
  const point = padded.length + exponent;
  return `${padded.slice(0, point)}.${padded.slice(point)}`;
}

/** The 16 bytes of a BSON Decimal128 at `offset` as exact text. */
export function decimal128Text(view: DataView, offset: number): string {
  const low = littleEndian(view, offset);
  const high = littleEndian(view, offset + 8);
  const sign = high >> 63n === 1n ? '-' : '';
  const combination = Number((high >> 58n) & 0x1fn);
  if (combination === 0b11111) return 'NaN';
  if (combination === 0b11110) return `${sign}Infinity`;

  // The other forms starting 11 hold a coefficient too large to be valid: zero, by the standard.
  const large = combination >> 3 === 0b11;
  const biased = Number((high >> (large ? 47n : 49n)) & 0x3fffn);
  const coefficient = large ? 0n : ((high & ((1n << 49n) - 1n)) << 64n) | low;
  const digits = coefficient > MAX_COEFFICIENT ? '0' : coefficient.toString();
  return `${sign}${decimalText(digits, biased - EXPONENT_BIAS)}`;
}

const DECIMAL_TEXT = /^([+-])?(\d*)\.?(\d*)(?:[eE]([+-]?\d+))?$/;
const MAX_DIGITS = 34;
const MIN_EXPONENT = -6176;
const MAX_EXPONENT = 6111;
const SIGN_BIT = 1n << 127n;
const INFINITY_BITS = 0x78n << 120n;
const NAN_BITS = 0x7cn << 120n;

function bytesOf(bits: bigint): Uint8Array {
  const bytes = new Uint8Array(16);
  for (let at = 0; at < bytes.length; at++) {
    bytes[at] = Number((bits >> BigInt(at * 8)) & 0xffn);
  }
  return bytes;
}

/**
 * Decimal text as its 16 bytes; undefined when a Decimal128 cannot hold it
 * exactly. Never rounds: what comes back as text is what went in.
 */
export function decimal128Bytes(text: string): Uint8Array | undefined {
  if (/^[+-]?nan$/i.test(text)) return bytesOf(NAN_BITS);
  if (/^[+-]?inf(?:inity)?$/i.test(text)) {
    return bytesOf(INFINITY_BITS | (text.startsWith('-') ? SIGN_BIT : 0n));
  }
  const match = DECIMAL_TEXT.exec(text);
  if (!match) return undefined;
  const [, sign, whole = '', fraction = '', written = '0'] = match;
  if (whole === '' && fraction === '') return undefined;

  let digits = `${whole}${fraction}`.replace(/^0+(?=\d)/, '');
  let exponent = Number(written) - fraction.length;
  const zero = /^0+$/.test(digits);
  if (zero) {
    digits = '0';
    exponent = Math.min(Math.max(exponent, MIN_EXPONENT), MAX_EXPONENT);
  }
  // Trailing zeros can go, or come, to bring the number into range: the value stays.
  while ((digits.length > MAX_DIGITS || exponent < MIN_EXPONENT) && digits.endsWith('0')) {
    digits = digits.slice(0, -1);
    exponent += 1;
  }
  while (exponent > MAX_EXPONENT && digits.length < MAX_DIGITS) {
    digits += '0';
    exponent -= 1;
  }
  if (digits.length > MAX_DIGITS || exponent < MIN_EXPONENT || exponent > MAX_EXPONENT) {
    return undefined;
  }
  const bits = (BigInt(exponent + EXPONENT_BIAS) << 113n) | BigInt(digits);
  return bytesOf(sign === '-' ? bits | SIGN_BIT : bits);
}
