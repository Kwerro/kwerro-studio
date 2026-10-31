// SPDX-License-Identifier: GPL-3.0-or-later

import { DOCUMENT_TEXT_MAX_LENGTH } from '@burrowly/shared';
import type { BsonDocument } from '../ejson/value';
import type { QueryParseResult } from '../query/errors';
import { parseQueryDocument } from '../query/parse';

/**
 * Reads a whole document as the user edits it: the query syntax, without the
 * query length limit, and accepting the deprecated `undefined` so documents
 * that hold it can still be edited elsewhere. Nothing is evaluated.
 */
export function parseDocumentText(text: string): QueryParseResult<BsonDocument> {
  return parseQueryDocument(text, { maxLength: DOCUMENT_TEXT_MAX_LENGTH, allowUndefined: true });
}
