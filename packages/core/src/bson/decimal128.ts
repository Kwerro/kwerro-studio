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
