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
}

/**
 * Maps a driver error from a read operation to a user-facing error. Only the
 * error's class and numeric code are inspected: server messages can quote
 * document values, so they never reach the user or the logs.
 */
export function toBrowseError(error: unknown): UserFacingError {
  if (error instanceof UserFacingError) return error;
  const { name, code } = (error ?? {}) as ErrorLike;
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

/** A code that is safe to log: the server's numeric code or the driver error's class. */
export function loggableErrorCode(error: unknown): string | number | undefined {
  const { name, code } = (error ?? {}) as ErrorLike;
  if (typeof code === 'number') return code;
  return typeof name === 'string' ? name : undefined;
}
