// SPDX-License-Identifier: GPL-3.0-or-later

import { Double, Int32 } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { UserFacingError } from '../ipc/user-facing-error';
import { loggableErrorCode, queryRejection, toBrowseError } from './browse-errors';

function driverError(name: string, fields: Record<string, unknown> = {}): Error {
  return Object.assign(new Error('server said: {"secret": "document value"}'), { name, ...fields });
}

describe('toBrowseError', () => {
  it.each([
    ['an aborted operation', driverError('AbortError'), 'CANCELLED'],
    ['a driver abort', driverError('MongoAbortError'), 'CANCELLED'],
    ['an unauthorized server error', driverError('MongoServerError', { code: 13 }), 'UNAUTHORIZED'],
    ['an expired maxTimeMS', driverError('MongoServerError', { code: 50 }), 'TIMEOUT'],
    ['an exceeded time limit', driverError('MongoServerError', { code: 262 }), 'TIMEOUT'],
    ['a client-side timeout', driverError('MongoOperationTimeoutError'), 'TIMEOUT'],
    ['a lost server', driverError('MongoServerSelectionError'), 'UNAVAILABLE'],
    ['a network error', driverError('MongoNetworkError'), 'UNAVAILABLE'],
    ['any other server error', driverError('MongoServerError', { code: 2 }), 'DATABASE_ERROR'],
    ['a non-error value', 'boom', 'DATABASE_ERROR'],
  ])('classifies %s', (_label, error, code) => {
    expect(toBrowseError(error).code).toBe(code);
  });

  it('never passes on the server message', () => {
    const error = toBrowseError(driverError('MongoServerError', { code: 2 }));
    expect(error.message).not.toContain('document value');
  });

  it('keeps errors that are already user-facing', () => {
    const original = new UserFacingError('NOT_CONNECTED', 'Connect first.');
    expect(toBrowseError(original)).toBe(original);
  });
});

describe('loggableErrorCode', () => {
  it('prefers the numeric server code, then the class name', () => {
    expect(loggableErrorCode(driverError('MongoServerError', { code: 13 }))).toBe(13);
    expect(loggableErrorCode(driverError('MongoNetworkError'))).toBe('MongoNetworkError');
    expect(loggableErrorCode(undefined)).toBeUndefined();
  });
});

/*
 * Reads that keep BSON types also decode the server's error reply that way,
 * so codes arrive as Int32 or Double instances. Before this was handled, a
 * find that ran out of time was reported as DATABASE_ERROR, not TIMEOUT.
 */
describe('error codes decoded as BSON numbers', () => {
  const serverError = (code: unknown, codeName: string) =>
    Object.assign(new Error('server message'), { name: 'MongoServerError', code, codeName });

  it('recognises time limits', () => {
    expect(toBrowseError(serverError(new Int32(50), 'MaxTimeMSExpired')).code).toBe('TIMEOUT');
    expect(toBrowseError(serverError(new Double(50), 'MaxTimeMSExpired')).code).toBe('TIMEOUT');
  });

  it('recognises missing privileges', () => {
    expect(toBrowseError(serverError(new Int32(13), 'Unauthorized')).code).toBe('UNAUTHORIZED');
  });

  it('recognises refused queries', () => {
    expect(queryRejection(serverError(new Int32(2), 'BadValue'))?.code).toBe('INVALID_QUERY');
  });

  it('logs the plain number', () => {
    expect(loggableErrorCode(serverError(new Int32(50), 'MaxTimeMSExpired'))).toBe(50);
  });
});
