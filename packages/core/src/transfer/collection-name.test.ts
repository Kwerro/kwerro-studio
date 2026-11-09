// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { MAX_NAMESPACE_BYTES, checkCollectionName } from './collection-name';

describe('checkCollectionName', () => {
  it('takes ordinary names, dots and spaces included', () => {
    expect(checkCollectionName('shop', 'orders')).toBeUndefined();
    expect(checkCollectionName('shop', 'orders.2026 archive')).toBeUndefined();
    expect(checkCollectionName('shop', 'systems')).toBeUndefined();
  });

  it('refuses an empty name, $ and the null character', () => {
    expect(checkCollectionName('shop', '')).toBe('empty');
    expect(checkCollectionName('shop', 'a$b')).toBe('invalid');
    expect(checkCollectionName('shop', '$cmd')).toBe('invalid');
    expect(checkCollectionName('shop', 'a\0b')).toBe('invalid');
  });

  it("refuses the server's system collections", () => {
    expect(checkCollectionName('shop', 'system.js')).toBe('system');
  });

  it('counts the whole namespace in UTF-8 bytes', () => {
    const fits = 'a'.repeat(MAX_NAMESPACE_BYTES - 'shop.'.length);
    expect(checkCollectionName('shop', fits)).toBeUndefined();
    expect(checkCollectionName('shop', `${fits}a`)).toBe('tooLong');
    // Two bytes each: half as many fit.
    const wide = 'é'.repeat(Math.floor((MAX_NAMESPACE_BYTES - 'shop.'.length) / 2) + 1);
    expect(checkCollectionName('shop', wide)).toBe('tooLong');
  });
});
