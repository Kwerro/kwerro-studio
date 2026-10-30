// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { formatBytes, formatDuration } from './format';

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

describe('formatDuration', () => {
  it.each([
    [0, '0 seconds'],
    [45, '45 seconds'],
    [3_600, '1 hour'],
    [5_400, '90 minutes'],
    [2_592_000, '30 days'],
  ])('formats %d seconds', (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });
});
