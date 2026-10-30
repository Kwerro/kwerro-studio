// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { ConnectionFailure, classifyConnectionError } from './connection-errors';

function nodeError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function named(name: string, message: string, extra: object = {}): Error {
  return Object.assign(new Error(message), { name }, extra);
}

/** Shaped like the driver's MongoServerSelectionError: causes hide in reason.servers. */
function serverSelection(...serverErrors: Error[]): Error {
  const servers = new Map(serverErrors.map((error, i) => [`h${i}:27017`, { error }]));
  return named('MongoServerSelectionError', 'Server selection timed out after 10000 ms', {
    reason: { servers },
  });
}

describe('classifyConnectionError', () => {
  it.each([
    [
      'authentication failure',
      named('MongoServerError', 'Authentication failed.', {
        code: 18,
        codeName: 'AuthenticationFailed',
      }),
      'AUTH_FAILED',
    ],
    [
      'unknown host',
      serverSelection(
        named('MongoNetworkError', 'getaddrinfo ENOTFOUND nope', {
          cause: nodeError('ENOTFOUND', 'getaddrinfo ENOTFOUND nope'),
        }),
      ),
      'HOST_NOT_FOUND',
    ],
    [
      'missing SRV record',
      nodeError('ENOTFOUND', 'querySrv ENOTFOUND _mongodb._tcp.x'),
      'HOST_NOT_FOUND',
    ],
    [
      'refused connection',
      serverSelection(
        named('MongoNetworkError', 'connect ECONNREFUSED 127.0.0.1:1', {
          cause: nodeError('ECONNREFUSED', 'connect ECONNREFUSED'),
        }),
      ),
      'CONNECTION_REFUSED',
    ],
    [
      'untrusted certificate',
      serverSelection(
        nodeError('SELF_SIGNED_CERT_IN_CHAIN', 'self-signed certificate in certificate chain'),
      ),
      'TLS_FAILED',
    ],
    [
      'host name mismatch',
      nodeError(
        'ERR_TLS_CERT_ALTNAME_INVALID',
        "Hostname/IP does not match certificate's altnames",
      ),
      'TLS_FAILED',
    ],
    ['bare server selection timeout', serverSelection(), 'TIMEOUT'],
    ['network timeout', named('MongoNetworkTimeoutError', 'connection timed out'), 'TIMEOUT'],
    [
      'bad option',
      named('MongoParseError', 'option foo is not supported'),
      'INVALID_CONFIGURATION',
    ],
    ['anything else', new Error('weird'), 'UNKNOWN'],
  ])('maps %s', (_label, error, code) => {
    expect(classifyConnectionError(error).code).toBe(code);
  });

  it('prefers the most actionable cause', () => {
    const error = serverSelection(
      nodeError('ECONNREFUSED', 'connect ECONNREFUSED'),
      named('MongoServerError', 'Authentication failed.', { code: 18 }),
    );
    expect(classifyConnectionError(error).code).toBe('AUTH_FAILED');
  });

  it('redacts credentials from the detail and caps its length', () => {
    const error = new Error(`failed for mongodb://alice:hunter2@h/ ${'x'.repeat(1_000)}`);
    const { detail } = classifyConnectionError(error);
    expect(detail).not.toContain('hunter2');
    expect(detail?.length).toBeLessThanOrEqual(500);
  });

  it('passes pre-classified failures through', () => {
    expect(classifyConnectionError(new ConnectionFailure('CANCELLED'))).toEqual({
      code: 'CANCELLED',
    });
    expect(
      classifyConnectionError(new ConnectionFailure('TLS_FILE_NOT_FOUND', 'tlsCAFile')),
    ).toEqual({
      code: 'TLS_FILE_NOT_FOUND',
      detail: 'tlsCAFile',
    });
  });

  it('survives cyclic causes and non-errors', () => {
    const a: { message: string; cause?: unknown } = { message: 'a' };
    a.cause = a;
    expect(classifyConnectionError(a).code).toBe('UNKNOWN');
    expect(classifyConnectionError('string')).toEqual({ code: 'UNKNOWN' });
  });
});
