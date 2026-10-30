// SPDX-License-Identifier: GPL-3.0-or-later

import { redactSecrets } from '@burrowly/core';
import type { ConnectionError, ConnectionErrorCode } from '@burrowly/shared';

/** A failure the service has already classified (pre-checks, SSH, cancellation). */
export class ConnectionFailure extends Error {
  readonly code: ConnectionErrorCode;

  constructor(code: ConnectionErrorCode, detail?: string) {
    super(detail ?? code);
    this.name = 'ConnectionFailure';
    this.code = code;
  }
}

const DETAIL_MAX_LENGTH = 500;

const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'EPROTO',
]);

interface ErrorLike {
  name?: unknown;
  code?: unknown;
  codeName?: unknown;
  message?: unknown;
  cause?: unknown;
  reason?: unknown;
  dependencyName?: unknown;
}

/**
 * Flattens a driver error into every error it wraps: `cause` chains and, for
 * server selection errors, the last error seen for each server.
 */
function collectErrors(root: unknown): ErrorLike[] {
  const found: ErrorLike[] = [];
  const pending: unknown[] = [root];
  while (pending.length > 0 && found.length < 32) {
    const current = pending.shift();
    if (current === null || typeof current !== 'object' || found.includes(current)) continue;
    const error = current as ErrorLike;
    found.push(error);
    pending.push(error.cause);
    const servers = (error.reason as { servers?: unknown } | undefined)?.servers;
    if (servers instanceof Map) {
      for (const server of servers.values()) pending.push((server as { error?: unknown }).error);
    }
  }
  return found;
}

function classifyOne(error: ErrorLike): ConnectionErrorCode | undefined {
  const name = typeof error.name === 'string' ? error.name : '';
  const code = error.code;
  const message = typeof error.message === 'string' ? error.message : '';

  if (name === 'MongoMissingDependencyError' && error.dependencyName === 'kerberos') {
    return 'KERBEROS_UNAVAILABLE';
  }
  // AWS SDK credential lookups (also wrapped by the driver as MongoAWSError).
  if (name === 'TokenProviderError' || /aws sso login|SSO session/i.test(message)) {
    return 'AWS_SSO_LOGIN_REQUIRED';
  }
  if (
    name === 'CredentialsProviderError' ||
    (name === 'MongoMissingCredentialsError' && /MONGODB-AWS/.test(message))
  ) {
    return 'AWS_CREDENTIALS_NOT_FOUND';
  }
  if (code === 334 || error.codeName === 'MechanismUnavailable')
    return 'AUTH_MECHANISM_UNAVAILABLE';
  if (
    code === 18 ||
    error.codeName === 'AuthenticationFailed' ||
    /authentication failed/i.test(message)
  ) {
    return 'AUTH_FAILED';
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /querySrv|getaddrinfo/i.test(message)) {
    return 'HOST_NOT_FOUND';
  }
  if (
    (typeof code === 'string' && (TLS_ERROR_CODES.has(code) || /^ERR_(TLS|SSL)_/.test(code))) ||
    /certificate|self[- ]signed|SSL routines|TLS/i.test(message)
  ) {
    return 'TLS_FAILED';
  }
  if (code === 'ECONNREFUSED') return 'CONNECTION_REFUSED';
  if (code === 'ETIMEDOUT' || name === 'MongoNetworkTimeoutError') return 'TIMEOUT';
  if (
    name === 'MongoParseError' ||
    name === 'MongoInvalidArgumentError' ||
    name === 'MongoAPIError'
  ) {
    return 'INVALID_CONFIGURATION';
  }
  return undefined;
}

/** The order to report causes in when several are present: the most actionable first. */
const PRIORITY: ConnectionErrorCode[] = [
  'KERBEROS_UNAVAILABLE',
  'KERBEROS_FAILED',
  'AWS_SSO_LOGIN_REQUIRED',
  'AWS_CREDENTIALS_NOT_FOUND',
  'AUTH_MECHANISM_UNAVAILABLE',
  'AUTH_FAILED',
  'HOST_NOT_FOUND',
  'TLS_FAILED',
  'CONNECTION_REFUSED',
  'TIMEOUT',
  'INVALID_CONFIGURATION',
];

/**
 * The error the Kerberos library raised during a GSSAPI sign-in, if any. The
 * driver passes these through unchanged: a plain `Error` with only a GSSAPI
 * or SSPI message, so they are recognised by shape and only where GSSAPI was
 * in use. Driver and network errors all have their own class or a code.
 */
export function kerberosFailure(error: unknown): ConnectionFailure | undefined {
  const found = collectErrors(error).find(
    (e) => e.name === 'Error' && e.code === undefined && e.codeName === undefined,
  );
  if (!found) return undefined;
  const message = typeof found.message === 'string' ? found.message.trim() : '';
  return new ConnectionFailure('KERBEROS_FAILED', message || undefined);
}

/**
 * Maps any failure from connecting into a stable code plus a redacted,
 * length-limited technical detail. Never includes credentials.
 */
export function classifyConnectionError(error: unknown): ConnectionError {
  if (error instanceof ConnectionFailure) {
    return error.message === error.code
      ? { code: error.code }
      : { code: error.code, detail: redactSecrets(error.message).slice(0, DETAIL_MAX_LENGTH) };
  }

  const errors = collectErrors(error);
  const codes = new Set(errors.map(classifyOne).filter((code) => code !== undefined));
  let code = PRIORITY.find((candidate) => codes.has(candidate));
  if (!code) {
    // Server selection gave up without a more specific cause.
    code = errors.some((e) => e.name === 'MongoServerSelectionError') ? 'TIMEOUT' : 'UNKNOWN';
  }

  const message = errors
    .map((e) => (typeof e.message === 'string' ? e.message : ''))
    .find((text) => text.length > 0);
  return message ? { code, detail: redactSecrets(message).slice(0, DETAIL_MAX_LENGTH) } : { code };
}
