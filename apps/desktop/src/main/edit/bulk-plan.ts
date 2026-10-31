// SPDX-License-Identifier: GPL-3.0-or-later

import type { Document } from 'mongodb';
import { parseQueryDocument } from '@burrowly/core';
import { UserFacingError } from '../ipc/user-facing-error';
import { position } from '../query/query-documents';
import { driverValue } from './update-plan';

/** Prefix that lets the parser read an array where it expects a document. */
const WRAPPER = '{ v: ';

function invalid(text: string, offset: number): UserFacingError {
  const { line, column } = position(text, offset);
  return new UserFacingError(
    'INVALID_QUERY',
    `The update is not valid (line ${line}, column ${column}).`,
  );
}

/**
 * The update of a bulk change, as the driver takes it: an update document
 * whose every top-level key is an operator (`{ $set: … }`), or an
 * aggregation pipeline (`[{ $set: … }]`). A plain document would replace
 * every matching document, so it is refused. Parsed here, never evaluated.
 */
export function bulkUpdate(text: string): Document | Document[] {
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) {
    const leading = text.indexOf('[');
    const parsed = parseQueryDocument(`${WRAPPER}${text.slice(leading)} }`);
    if (!parsed.ok)
      throw invalid(text, Math.max(0, parsed.error.offset - WRAPPER.length + leading));
    const pipeline = parsed.value.fields[0]?.[1];
    if (pipeline?.type !== 'array' || pipeline.items.length === 0) throw invalid(text, leading);
    if (!pipeline.items.every((stage) => stage.type === 'document' && stage.fields.length === 1)) {
      throw new UserFacingError(
        'INVALID_QUERY',
        'Each stage of the pipeline is one { $stage: … }.',
      );
    }
    return pipeline.items.map((stage) => driverValue(stage) as Document);
  }
  const parsed = parseQueryDocument(text);
  if (!parsed.ok) throw invalid(text, parsed.error.offset);
  const { fields } = parsed.value;
  if (fields.length === 0 || !fields.every(([key]) => key.startsWith('$'))) {
    throw new UserFacingError(
      'INVALID_QUERY',
      'Use update operators, e.g. { $set: { field: value } }, or a pipeline in [ ].',
    );
  }
  return driverValue(parsed.value) as Document;
}
