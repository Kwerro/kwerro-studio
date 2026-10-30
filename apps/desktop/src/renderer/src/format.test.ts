// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { formatBytes } from './format';

describe('formatBytes', () => {
  it.each([
    [0, '0 byte'],
    [512, '512 byte'],
    [8192, '8 kB'],
    [1536 * 1024, '1.5 MB'],
    [250 * 1024 ** 3, '250 GB'],
    [3 * 1024 ** 6, '3,072 PB'],
  ])('formats %d bytes', (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });
});
