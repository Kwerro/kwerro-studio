// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { ConnectionFailure, classifyConnectionError, kerberosFailure } from './connection-errors';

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
    [
      'no AWS credentials in the chain',
      named('CredentialsProviderError', 'Could not load credentials from any providers'),
      'AWS_CREDENTIALS_NOT_FOUND',
    ],
    [
      'an unknown AWS profile, wrapped by the driver',
      named('MongoAWSError', 'Could not resolve credentials using profile: [nope]', {
        cause: named(
          'CredentialsProviderError',
          'Could not resolve credentials using profile: [nope] in configuration/credentials file(s).',
        ),
      }),
      'AWS_CREDENTIALS_NOT_FOUND',
    ],
    [
      'empty temporary AWS credentials',
      named('MongoMissingCredentialsError', 'Could not obtain temporary MONGODB-AWS credentials'),
      'AWS_CREDENTIALS_NOT_FOUND',
    ],
    [
      'an expired SSO session',
      named(
        'CredentialsProviderError',
        "The SSO session token associated with profile=dev was not found or is invalid. To refresh this SSO session run 'aws sso login' with the corresponding profile.",
      ),
      'AWS_SSO_LOGIN_REQUIRED',
    ],
    [
      'an SSO token refresh failure',
      named('TokenProviderError', 'Token is expired'),
      'AWS_SSO_LOGIN_REQUIRED',
    ],
    [
      'a mechanism the server does not offer',
      named(
        'MongoServerError',
        'Received authentication for mechanism MONGODB-AWS which is not enabled',
        {
          code: 334,
          codeName: 'MechanismUnavailable',
        },
      ),
      'AUTH_MECHANISM_UNAVAILABLE',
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

  it('redacts AWS key IDs and session tokens from the detail', () => {
    const error = named(
      'MongoServerError',
      'denied for AKIAIOSFODNN7EXAMPLE with AWS_SESSION_TOKEN:abc123',
    );
    const { detail } = classifyConnectionError(error);
    expect(detail).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(detail).not.toContain('abc123');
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

describe('Kerberos errors', () => {
  it('reports the driver missing the kerberos module as KERBEROS_UNAVAILABLE', () => {
    const error = named(
      'MongoMissingDependencyError',
      'Optional module `kerberos` not found. Please install it to enable kerberos authentication',
      { dependencyName: 'kerberos' },
    );
    expect(classifyConnectionError(error).code).toBe('KERBEROS_UNAVAILABLE');
    expect(
      classifyConnectionError(
        named('MongoMissingDependencyError', 'x', { dependencyName: 'snappy' }),
      ).code,
    ).toBe('UNKNOWN');
  });

  it('recognises the plain errors the Kerberos library raises', () => {
    // As the macOS (Heimdal) GSSAPI library reports a missing ticket.
    const gss = new Error(' Miscellaneous failure (see text): no credential for 2F20FB85');
    expect(classifyConnectionError(kerberosFailure(gss))).toEqual({
      code: 'KERBEROS_FAILED',
      detail: 'Miscellaneous failure (see text): no credential for 2F20FB85',
    });
    expect(kerberosFailure(serverSelection(gss))?.code).toBe('KERBEROS_FAILED');
  });

  it('leaves driver and network errors alone', () => {
    expect(kerberosFailure(nodeError('ECONNREFUSED', 'connect ECONNREFUSED'))).toBeUndefined();
    expect(kerberosFailure(named('MongoServerError', 'denied', { code: 18 }))).toBeUndefined();
    expect(kerberosFailure(new ConnectionFailure('CANCELLED'))).toBeUndefined();
  });
});
