// SPDX-License-Identifier: GPL-3.0-or-later

import type { Document } from 'mongodb';
import { parseQueryDocument } from '@burrowly/core';
import { UserFacingError } from '../ipc/user-facing-error';
import { QueryValueError, toDriverDocument } from './to-driver';

export type QueryPart = 'filter' | 'projection' | 'sort';

/** Line and column (both from 1) of an offset, so messages can point without quoting. */
export function position(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  const lines = before.split(/\r\n|\r|\n/);
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

/**
 * The driver document for the query bar's filter or projection text, or
 * undefined when the text holds no fields. The text is parsed here, in main,
 * whatever the renderer checked. Messages give a position, never the text,
 * which can hold personal data.
 */
export function queryDocument(text: string, part: QueryPart): Document | undefined {
  const result = parseQueryDocument(text);
  if (!result.ok) {
    const { line, column } = position(text, result.error.offset);
    throw new UserFacingError(
      'INVALID_QUERY',
      `The ${part} is not valid (line ${line}, column ${column}).`,
    );
  }
  if (result.value.fields.length === 0) return undefined;
  try {
    return toDriverDocument(result.value);
  } catch (error: unknown) {
    if (!(error instanceof QueryValueError)) throw error;
    throw new UserFacingError(
      'INVALID_QUERY',
      `The ${part} holds a value the server cannot be sent (${error.valueType}).`,
    );
  }
}
