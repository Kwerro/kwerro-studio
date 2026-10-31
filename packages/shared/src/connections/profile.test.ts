// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  ConnectionFormSchema,
  ConnectionProfileSchema,
  SecretUpdatesSchema,
  defaultConnectionForm,
  type ConnectionProfile,
} from './profile';

const now = '2026-10-30T12:00:00.000Z';

function profile(overrides: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    id: '3f1c2a4e-8b7d-4c5e-9f0a-1b2c3d4e5f60',
    name: 'Local',
    folder: '',
    color: 'none',
    readOnly: false,
    rememberHistory: true,
    editorMode: 'form',
    connection: defaultConnectionForm(),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('ConnectionProfileSchema', () => {
  it('accepts a minimal profile and one with an SSH tunnel', () => {
    expect(ConnectionProfileSchema.safeParse(profile()).success).toBe(true);
    const withSsh = profile({
      ssh: { host: 'bastion.example.com', port: 22, username: 'ops', authMethod: 'agent' },
    });
    expect(ConnectionProfileSchema.safeParse(withSsh).success).toBe(true);
  });

  it.each([
    ['an empty name', { name: '  ' }],
    ['an unknown color', { color: 'chartreuse' }],
    ['a non-UUID id', { id: 'abc' }],
    ['a stray password field', { password: 'x' }],
  ])('rejects %s', (_label, overrides) => {
    expect(ConnectionProfileSchema.safeParse({ ...profile(), ...overrides }).success).toBe(false);
  });
});

describe('ConnectionFormSchema', () => {
  const form = defaultConnectionForm();

  it.each([
    [
      'an SRV form with a port',
      { scheme: 'mongodb+srv', hosts: [{ host: 'c.example.net', port: 1 }] },
    ],
    [
      'an SRV form with two hosts',
      { scheme: 'mongodb+srv', hosts: [{ host: 'a' }, { host: 'b' }] },
    ],
    ['a host containing a slash', { hosts: [{ host: 'a/b' }] }],
    ['no hosts', { hosts: [] }],
    ['a form-managed key in options', { options: [{ key: 'TLS', value: 'true' }] }],
  ])('rejects %s', (_label, overrides) => {
    expect(ConnectionFormSchema.safeParse({ ...form, ...overrides }).success).toBe(false);
  });

  it('refuses to store an AWS session token as a mechanism property', () => {
    const withToken = {
      ...form,
      auth: { mechanism: 'MONGODB-AWS', mechanismProperties: { aws_session_token: 't' } },
    };
    expect(ConnectionFormSchema.safeParse(withToken).success).toBe(false);
  });

  it('accepts each AWS credential source and Kerberos credential', () => {
    for (const aws of [
      { source: 'default' },
      { source: 'profile', profile: 'AdministratorAccess-123456789012' },
      { source: 'accessKeys' },
    ]) {
      const parsed = ConnectionFormSchema.safeParse({
        ...form,
        auth: { mechanism: 'MONGODB-AWS', aws },
      });
      expect(parsed.success).toBe(true);
    }
    for (const credential of ['ticket', 'password']) {
      const parsed = ConnectionFormSchema.safeParse({
        ...form,
        auth: { mechanism: 'GSSAPI', username: 'u@EXAMPLE.COM', kerberos: { credential } },
      });
      expect(parsed.success).toBe(true);
    }
  });

  it.each([
    ['a profile source without a profile name', { source: 'profile' }],
    ['a blank profile name', { source: 'profile', profile: '   ' }],
    ['a profile name with spaces', { source: 'profile', profile: 'my profile' }],
    ['an unknown source', { source: 'instance' }],
    ['an unknown field', { source: 'accessKeys', secretAccessKey: 'x' }],
  ])('rejects AWS settings with %s', (_label, aws) => {
    const parsed = ConnectionFormSchema.safeParse({
      ...form,
      auth: { mechanism: 'MONGODB-AWS', aws },
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects Kerberos settings with a password field', () => {
    const parsed = ConnectionFormSchema.safeParse({
      ...form,
      auth: { mechanism: 'GSSAPI', kerberos: { credential: 'password', password: 'x' } },
    });
    expect(parsed.success).toBe(false);
  });
});

describe('SecretUpdatesSchema', () => {
  it('distinguishes set, clear and keep', () => {
    expect(SecretUpdatesSchema.parse({ password: 'x', sshPassword: null })).toEqual({
      password: 'x',
      sshPassword: null,
    });
    expect(SecretUpdatesSchema.safeParse({ password: '' }).success).toBe(false);
    expect(SecretUpdatesSchema.safeParse({ apiKey: 'x' }).success).toBe(false);
  });
});
