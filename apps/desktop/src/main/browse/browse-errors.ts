// SPDX-License-Identifier: GPL-3.0-or-later

import { UserFacingError } from '../ipc/user-facing-error';

/** Server error codes we explain; see the server's error_codes.yml. */
const UNAUTHORIZED = 13;
const MAX_TIME_MS_EXPIRED = 50;
const EXCEEDED_TIME_LIMIT = 262;

const NETWORK_ERRORS = new Set([
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoServerSelectionError',
  'MongoTopologyClosedError',
  'MongoNotConnectedError',
]);

interface ErrorLike {
  name?: unknown;
  code?: unknown;
  codeName?: unknown;
}

/**
 * The server's numeric error code. Reads that keep BSON types (promoteValues
 * off) also decode the server's error reply that way, so the code can arrive
 * as an Int32 or Double instance rather than a number.
 */
export function numericCode(error: unknown): number | undefined {
  const { code } = (error ?? {}) as ErrorLike;
  if (typeof code === 'number') return code;
  if (typeof code === 'object' && code !== null && '_bsontype' in code) {
    const value = Number(code.valueOf());
    return Number.isFinite(value) ? value : undefined;
  }
  return undefined;
}

/**
 * Maps a driver error from a read operation to a user-facing error. Only the
 * error's class and numeric code are inspected: server messages can quote
 * document values, so they never reach the user or the logs. (The one
 * exception is `queryRejection`, whose messages quote the user's own query.)
 */
export function toBrowseError(error: unknown): UserFacingError {
  if (error instanceof UserFacingError) return error;
  const { name } = (error ?? {}) as ErrorLike;
  const code = numericCode(error);
  if (name === 'AbortError' || name === 'MongoAbortError') {
    return new UserFacingError('CANCELLED', 'The operation was cancelled.');
  }
  if (code === UNAUTHORIZED) {
    return new UserFacingError(
      'UNAUTHORIZED',
      'This user is not allowed to do that. Ask an administrator for the required role.',
    );
  }
  if (
    code === MAX_TIME_MS_EXPIRED ||
    code === EXCEEDED_TIME_LIMIT ||
    name === 'MongoOperationTimeoutError'
  ) {
    return new UserFacingError(
      'TIMEOUT',
      'The server took too long to answer. Try again, or narrow what you asked for.',
    );
  }
  if (typeof name === 'string' && NETWORK_ERRORS.has(name)) {
    return new UserFacingError(
      'UNAVAILABLE',
      'The server cannot be reached right now. Burrowly keeps retrying in the background.',
    );
  }
  return new UserFacingError('DATABASE_ERROR', 'The server could not complete the request.');
}

/**
 * Server errors caused by the query itself: an unknown operator, an invalid
 * regex, `$where` code that does not parse, a projection mixing inclusion and
 * exclusion. Numbered assertions ("Location…" errors) are how the server
 * reports most query validation failures.
 */
const QUERY_REJECTIONS = new Set([
  2, // BadValue
  9, // FailedToParse
  14, // TypeMismatch
  139, // JSInterpreterFailure
  168, // InvalidPipelineOperator
]);

/** How much of the server's explanation a refused query shows. */
const SERVER_MESSAGE_MAX_LENGTH = 300;

/**
 * The user-facing error for a server that refused a query because of what it
 * says, or undefined for any other failure. The server's own explanation
 * ("unknown operator: $gtt") is shown, shortened: it quotes only the query the
 * user typed. It goes to the user alone; logs keep only the code.
 */
export function queryRejection(error: unknown): UserFacingError | undefined {
  const { codeName } = (error ?? {}) as ErrorLike;
  const code = numericCode(error);
  const rejected =
    (typeof code === 'number' && QUERY_REJECTIONS.has(code)) ||
    (typeof codeName === 'string' && codeName.startsWith('Location'));
  if (!rejected) return undefined;
  const explanation = serverMessage(error);
  return new UserFacingError(
    'INVALID_QUERY',
    explanation
      ? `The server refused this query: ${explanation}`
      : 'The server refused this query. Check its operators, values and projection.',
  );
}

export function serverMessage(error: unknown): string | undefined {
  const { errmsg, message } = (error ?? {}) as { errmsg?: unknown; message?: unknown };
  const raw = typeof errmsg === 'string' ? errmsg : typeof message === 'string' ? message : '';
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > SERVER_MESSAGE_MAX_LENGTH
    ? `${text.slice(0, SERVER_MESSAGE_MAX_LENGTH - 1)}…`
    : text;
}

/** A code that is safe to log: the server's numeric code or the driver error's class. */
export function loggableErrorCode(error: unknown): string | number | undefined {
  const code = numericCode(error);
  if (code !== undefined) return code;
  const { name } = (error ?? {}) as ErrorLike;
  return typeof name === 'string' ? name : undefined;
}
