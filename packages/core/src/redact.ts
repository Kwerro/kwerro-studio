// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Redaction helpers for logging. Burrowly must never log connection strings,
 * passwords or document contents; run anything user-supplied through these
 * before it reaches a log line.
 */

export const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_PATTERN =
  /pass(word|phrase)?|secret|token|api[-_]?key|private[-_]?key|credential|auth|cookie|session|uri|connection[-_]?string/i;

// Matches `scheme://user:password@` or `scheme://user@` userinfo in any URI.
const URI_USERINFO_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;

// Matches sensitive query-string options such as `?password=...` or `&authMechanismProperties=...`.
const URI_SENSITIVE_PARAM_PATTERN =
  /([?&](?:password|tlsCertificateKeyFilePassword|authMechanismProperties|sshPassword|passphrase)=)[^&\s]*/gi;

// AWS access key IDs: long-term (AKIA), temporary (ASIA) and other IAM unique-ID prefixes.
const AWS_ACCESS_KEY_ID_PATTERN = /\b(?:AKIA|ASIA|ABIA|ACCA|AIDA|AROA)[A-Z0-9]{16}\b/g;

// An AWS session token written as a mechanism property or setting, e.g. `AWS_SESSION_TOKEN:...`.
const AWS_SESSION_TOKEN_PATTERN = /(AWS_SESSION_TOKEN\s*[:=]\s*)[^,&\s]+/gi;

/** Removes credentials embedded in URIs anywhere inside a string. */
export function redactUris(text: string): string {
  return text
    .replace(URI_USERINFO_PATTERN, `$1${REDACTED}@`)
    .replace(URI_SENSITIVE_PARAM_PATTERN, `$1${REDACTED}`);
}

/**
 * Removes every credential Burrowly can recognise inside a string: URI
 * credentials, AWS access key IDs and AWS session tokens.
 */
export function redactSecrets(text: string): string {
  return redactUris(text)
    .replace(AWS_ACCESS_KEY_ID_PATTERN, REDACTED)
    .replace(AWS_SESSION_TOKEN_PATTERN, `$1${REDACTED}`);
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

/**
 * Returns a deep copy of `value` that is safe to log: values under sensitive
 * keys are replaced, and credentials inside strings are stripped.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return REDACTED;
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = isSensitiveKey(key) ? REDACTED : redact(inner, depth + 1);
    }
    return out;
  }
  return value;
}
