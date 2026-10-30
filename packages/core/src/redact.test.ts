// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { REDACTED, redact, redactSecrets, redactUris } from './redact';

describe('redactUris', () => {
  it('strips user and password from a standard URI', () => {
    expect(redactUris('mongodb://alice:s3cret@db.example.com:27017/app')).toBe(
      `mongodb://${REDACTED}@db.example.com:27017/app`,
    );
  });

  it('strips userinfo from an SRV URI embedded in a message', () => {
    expect(redactUris('failed: mongodb+srv://bob:pw@cluster.example.net/?retryWrites=true')).toBe(
      `failed: mongodb+srv://${REDACTED}@cluster.example.net/?retryWrites=true`,
    );
  });

  it('strips sensitive query parameters', () => {
    expect(
      redactUris('mongodb://h/?tls=true&tlsCertificateKeyFilePassword=abc&authSource=admin'),
    ).toBe(`mongodb://h/?tls=true&tlsCertificateKeyFilePassword=${REDACTED}&authSource=admin`);
  });

  it('leaves credential-free text untouched', () => {
    expect(redactUris('mongodb://localhost:27017')).toBe('mongodb://localhost:27017');
  });
});

describe('redact', () => {
  it('replaces values under sensitive keys and recurses', () => {
    expect(
      redact({
        host: 'localhost',
        password: 'hunter2',
        nested: { connectionString: 'mongodb://a:b@h', note: 'x' },
        list: ['mongodb://u:p@h'],
      }),
    ).toEqual({
      host: 'localhost',
      password: REDACTED,
      nested: { connectionString: REDACTED, note: 'x' },
      list: [`mongodb://${REDACTED}@h`],
    });
  });

  it('passes primitives through', () => {
    expect(redact(42)).toBe(42);
    expect(redact(null)).toBe(null);
  });
});

describe('redactSecrets', () => {
  it('strips AWS access key IDs and session tokens', () => {
    expect(redactSecrets('Key AKIAIOSFODNN7EXAMPLE and ASIAY34FZKBOKMUTVV7A failed')).toBe(
      `Key ${REDACTED} and ${REDACTED} failed`,
    );
    expect(redactSecrets('props AWS_SESSION_TOKEN:abc/def+ghi=,X:1')).toBe(
      `props AWS_SESSION_TOKEN:${REDACTED},X:1`,
    );
  });

  it('also strips URI credentials', () => {
    expect(redactSecrets('mongodb://u:p@h/')).toBe(`mongodb://${REDACTED}@h/`);
  });

  it('leaves words that only look similar', () => {
    expect(redactSecrets('AKIA is a prefix; AKIASHORT')).toBe('AKIA is a prefix; AKIASHORT');
  });

  it('is applied to strings by redact', () => {
    expect(redact({ message: 'denied for AKIAIOSFODNN7EXAMPLE' })).toEqual({
      message: `denied for ${REDACTED}`,
    });
  });
});
