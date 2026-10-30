// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { REDACTED, redact, redactUris } from './redact';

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
