// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonValue } from '../ejson/value';

/**
 * BSON numbers as exact rationals, so Int32, Int64, Double and Decimal128
 * compare by value as the server does: 1, 1n, 1.0 and Decimal 1.00 are equal;
 * a Double is its exact binary value (0.1 is not Decimal 0.1). NaN sorts
 * below every other number, and equals itself; -0 equals 0.
 */
export type ExactNumber =
  | { kind: 'nan' }
  | { kind: 'infinity'; negative: boolean }
  /** `num / den`, with `den` positive. */
  | { kind: 'finite'; num: bigint; den: bigint };

export type BsonNumber = Extract<BsonValue, { type: 'int32' | 'int64' | 'double' | 'decimal128' }>;

export const isBsonNumber = (value: BsonValue): value is BsonNumber =>
  value.type === 'int32' ||
  value.type === 'int64' ||
  value.type === 'double' ||
  value.type === 'decimal128';

function fromDouble(value: number): ExactNumber {
  if (Number.isNaN(value)) return { kind: 'nan' };
  if (!Number.isFinite(value)) return { kind: 'infinity', negative: value < 0 };
  if (value === 0) return { kind: 'finite', num: 0n, den: 1n };
  // The double's exact value from its bits: ±mantissa × 2^exponent.
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  const negative = bits >> 63n === 1n;
  const exponentBits = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & 0xfffffffffffffn;
  const mantissa = exponentBits === 0 ? fraction : fraction | (1n << 52n);
  const exponent = (exponentBits === 0 ? 1 : exponentBits) - 1075;
  const signed = negative ? -mantissa : mantissa;
  return exponent >= 0
    ? { kind: 'finite', num: signed << BigInt(exponent), den: 1n }
    : { kind: 'finite', num: signed, den: 1n << BigInt(-exponent) };
}

function fromDecimal(text: string): ExactNumber {
  const trimmed = text.trim();
  if (/^[-+]?nan$/i.test(trimmed)) return { kind: 'nan' };
  if (/^[-+]?inf(inity)?$/i.test(trimmed)) {
    return { kind: 'infinity', negative: trimmed.startsWith('-') };
  }
  const match = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/.exec(trimmed);
  if (!match) return { kind: 'nan' };
  const [, sign = '', whole = '', part = '', exp = '0'] = match;
  const digits = BigInt(`${whole}${part}` || '0');
  const exponent = Number(exp) - part.length;
  const signed = sign === '-' ? -digits : digits;
  return exponent >= 0
    ? { kind: 'finite', num: signed * 10n ** BigInt(exponent), den: 1n }
    : { kind: 'finite', num: signed, den: 10n ** BigInt(-exponent) };
}

export function exactNumber(value: BsonNumber): ExactNumber {
  switch (value.type) {
    case 'int32':
    case 'int64':
      return { kind: 'finite', num: BigInt(value.value), den: 1n };
    case 'double':
      return fromDouble(Number(value.value));
    case 'decimal128':
      return fromDecimal(value.value);
  }
}

const rank = (n: ExactNumber): number =>
  n.kind === 'nan' ? 0 : n.kind === 'infinity' ? (n.negative ? 1 : 3) : 2;

/** Orders two numbers as the server does: NaN, -Infinity, finite values, Infinity. */
export function compareExact(a: ExactNumber, b: ExactNumber): number {
  const byRank = rank(a) - rank(b);
  if (byRank !== 0 || a.kind !== 'finite' || b.kind !== 'finite') return Math.sign(byRank);
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

export const compareNumbers = (a: BsonNumber, b: BsonNumber): number =>
  compareExact(exactNumber(a), exactNumber(b));
