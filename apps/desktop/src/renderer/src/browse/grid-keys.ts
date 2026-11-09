// SPDX-License-Identifier: GPL-3.0-or-later

/** A cell of a grid: row 0 is the header, column 0 the document's number. */
export interface GridCell {
  row: number;
  col: number;
}

/** How many rows a page key moves. */
export const PAGE_ROWS = 10;

/**
 * Where a key moves the active cell of a grid with `rows` rows and `cols`
 * columns (headers included), as the WAI-ARIA grid pattern has it; null for a
 * key that does not move it.
 */
export function gridMove(
  key: string,
  from: GridCell,
  { rows, cols, ctrl }: { rows: number; cols: number; ctrl: boolean },
): GridCell | null {
  const clamp = (row: number, col: number): GridCell => ({
    row: Math.min(Math.max(row, 0), rows - 1),
    col: Math.min(Math.max(col, 0), cols - 1),
  });
  switch (key) {
    case 'ArrowDown':
      return clamp(from.row + 1, from.col);
    case 'ArrowUp':
      return clamp(from.row - 1, from.col);
    case 'ArrowRight':
      return clamp(from.row, from.col + 1);
    case 'ArrowLeft':
      return clamp(from.row, from.col - 1);
    case 'PageDown':
      return clamp(from.row + PAGE_ROWS, from.col);
    case 'PageUp':
      return clamp(from.row - PAGE_ROWS, from.col);
    case 'Home':
      return ctrl ? clamp(0, 0) : clamp(from.row, 0);
    case 'End':
      return ctrl ? clamp(rows - 1, cols - 1) : clamp(from.row, cols - 1);
    default:
      return null;
  }
}
