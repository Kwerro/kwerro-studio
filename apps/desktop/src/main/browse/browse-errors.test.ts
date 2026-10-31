// SPDX-License-Identifier: GPL-3.0-or-later

import { Double, Int32 } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { loggableErrorCode, queryRejection, toBrowseError } from './browse-errors';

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
