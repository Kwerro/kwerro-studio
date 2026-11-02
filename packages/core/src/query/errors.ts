// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Why query text could not be read. Errors carry a code and a position, never
 * the text itself, so they are safe to log; the UI quotes the text at the
 * position when it explains the error.
 */
export const queryErrorCodes = [
  'tooLong',
  'tooDeep',
  'unexpectedEnd',
  'unexpectedToken',
  'trailingInput',
  'notADocument',
  'unterminatedString',
  'unterminatedComment',
  'unterminatedRegex',
  'invalidEscape',
  'invalidNumber',
  'duplicateKey',
  'unknownIdentifier',
  'undefinedNotSupported',
  'dateNeedsNew',
  'invalidArguments',
  'invalidObjectId',
  'invalidDate',
  'invalidDecimal',
  'invalidUuid',
  'invalidBinary',
  'invalidRegexFlags',
  'invalidTimestamp',
  'invalidExtendedJson',
  'invalidSortDirection',
  'invalidSortField',
  'tooManySortFields',
  // Script mode: db.collection.find(…).sort(…).skip(…).limit(…)
  'notAQueryScript',
  'unsupportedMethod',
  'duplicateMethod',
  'expectedDocument',
  'invalidCount',
  // Script methods (Milestone 6.5)
  'notInChain',
  'invalidOption',
  'invalidOptionValue',
  'expectedArray',
  'expectedString',
  'leftToShell',
  // Script writes
  'expectedUpdate',
  'expectedReplacement',
  'invalidBulkOperation',
  // Aggregation: [ { $stage: … }, … ]
  'notAPipeline',
  'notAStage',
] as const;
export type QueryErrorCode = (typeof queryErrorCodes)[number];

export interface QuerySyntaxError {
  code: QueryErrorCode;
  /** Where the problem starts, in UTF-16 code units from the start of the text. */
  offset: number;
  /** How many code units it spans (at least 0; 0 at the end of the text). */
  length: number;
}

export type QueryParseResult<T> = { ok: true; value: T } | { ok: false; error: QuerySyntaxError };

export function isQueryErrorCode(value: unknown): value is QueryErrorCode {
  return typeof value === 'string' && (queryErrorCodes as readonly string[]).includes(value);
}
