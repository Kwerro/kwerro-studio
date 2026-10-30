// SPDX-License-Identifier: GPL-3.0-or-later

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte', 'petabyte'] as const;

/** A byte count in binary steps (1 KB = 1024 bytes), e.g. "8 kB" or "1.5 GB". */
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return new Intl.NumberFormat('en', {
    style: 'unit',
    unit: BYTE_UNITS[unit],
    unitDisplay: 'short',
    maximumFractionDigits: unit > 0 && value < 10 ? 1 : 0,
  }).format(value);
}

const counts = new Intl.NumberFormat('en');

/** A document count with thousands separators, e.g. "120,345". */
export function formatCount(count: number): string {
  return counts.format(count);
}
