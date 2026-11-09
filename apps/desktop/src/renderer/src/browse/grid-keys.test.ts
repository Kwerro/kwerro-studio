// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { PAGE_ROWS, gridMove } from './grid-keys';

const size = { rows: 30, cols: 5, ctrl: false };

describe('gridMove', () => {
  it('moves one cell with the arrow keys, stopping at the edges', () => {
    expect(gridMove('ArrowDown', { row: 1, col: 1 }, size)).toEqual({ row: 2, col: 1 });
    expect(gridMove('ArrowRight', { row: 1, col: 4 }, size)).toEqual({ row: 1, col: 4 });
    expect(gridMove('ArrowUp', { row: 0, col: 2 }, size)).toEqual({ row: 0, col: 2 });
    expect(gridMove('ArrowLeft', { row: 3, col: 0 }, size)).toEqual({ row: 3, col: 0 });
  });

  it('moves a page with Page Up and Page Down', () => {
    expect(gridMove('PageDown', { row: 1, col: 2 }, size)).toEqual({ row: 1 + PAGE_ROWS, col: 2 });
    expect(gridMove('PageDown', { row: 25, col: 2 }, size)).toEqual({ row: 29, col: 2 });
    expect(gridMove('PageUp', { row: 4, col: 2 }, size)).toEqual({ row: 0, col: 2 });
  });

  it('goes to the row ends with Home and End, and the grid corners with Ctrl', () => {
    expect(gridMove('Home', { row: 5, col: 3 }, size)).toEqual({ row: 5, col: 0 });
    expect(gridMove('End', { row: 5, col: 1 }, size)).toEqual({ row: 5, col: 4 });
    expect(gridMove('Home', { row: 5, col: 3 }, { ...size, ctrl: true })).toEqual({
      row: 0,
      col: 0,
    });
    expect(gridMove('End', { row: 5, col: 1 }, { ...size, ctrl: true })).toEqual({
      row: 29,
      col: 4,
    });
  });

  it('leaves other keys alone', () => {
    expect(gridMove('Enter', { row: 1, col: 1 }, size)).toBeNull();
    expect(gridMove('a', { row: 1, col: 1 }, size)).toBeNull();
  });
});
