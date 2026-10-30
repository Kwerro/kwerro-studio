// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { UserFacingError } from '../ipc/user-facing-error';
import { loggableErrorCode, toBrowseError } from './browse-errors';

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
