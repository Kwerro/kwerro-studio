// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { defaultConnectionForm, type ConnectionProfile } from '@burrowly/shared';
import {
  applicableSecretKinds,
  awsCredentialSource,
  kerberosCredential,
  mergeSecrets,
  savedSecretsOf,
} from './connection-secrets';

type Settings = Pick<ConnectionProfile, 'connection' | 'ssh'>;

const scramOverSsh: Settings = {
  connection: { ...defaultConnectionForm(), auth: { mechanism: 'DEFAULT', username: 'u' } },
  ssh: { host: 'bastion', port: 22, username: 'ops', authMethod: 'password' },
};

describe('applicableSecretKinds', () => {
  it('follows the auth, TLS and SSH settings', () => {
    expect([...applicableSecretKinds(scramOverSsh)].sort()).toEqual(['password', 'sshPassword']);

    const x509: Settings = {
      connection: {
        ...defaultConnectionForm(),
        auth: { mechanism: 'MONGODB-X509' },
        tls: { ...defaultConnectionForm().tls, mode: 'on', certificateKeyFile: '/c.pem' },
      },
      ssh: { host: 'b', port: 22, username: 'ops', authMethod: 'privateKey' },
    };
    expect([...applicableSecretKinds(x509)].sort()).toEqual([
      'sshPassphrase',
      'tlsCertificateKeyFilePassword',
    ]);
  });
});

describe('applicableSecretKinds for AWS and Kerberos', () => {
  const kinds = (auth: ConnectionProfile['connection']['auth']): string[] =>
    [...applicableSecretKinds({ connection: { ...defaultConnectionForm(), auth } })].sort();

  it('uses the secret key and session token only with access keys', () => {
    expect(kinds({ mechanism: 'MONGODB-AWS', aws: { source: 'accessKeys' } })).toEqual([
      'awsSessionToken',
      'password',
    ]);
    expect(kinds({ mechanism: 'MONGODB-AWS', aws: { source: 'profile', profile: 'p' } })).toEqual(
      [],
    );
    expect(kinds({ mechanism: 'MONGODB-AWS', aws: { source: 'default' } })).toEqual([]);
    // Unset means the SDK's default chain.
    expect(kinds({ mechanism: 'MONGODB-AWS', username: 'AKIA' })).toEqual([]);
  });

  it('uses the Kerberos password only in password mode', () => {
    expect(kinds({ mechanism: 'GSSAPI', kerberos: { credential: 'password' } })).toEqual([
      'password',
    ]);
    expect(kinds({ mechanism: 'GSSAPI', kerberos: { credential: 'ticket' } })).toEqual([]);
    expect(kinds({ mechanism: 'GSSAPI' })).toEqual([]);
  });

  it('defaults the AWS source and Kerberos credential', () => {
    expect(awsCredentialSource({})).toBe('default');
    expect(awsCredentialSource({ aws: { source: 'accessKeys' } })).toBe('accessKeys');
    expect(kerberosCredential({})).toBe('ticket');
    expect(kerberosCredential({ kerberos: { credential: 'password' } })).toBe('password');
  });
});

describe('mergeSecrets', () => {
  it('drops saved AWS keys when the source moves away from access keys', () => {
    const settings = (aws: NonNullable<ConnectionProfile['connection']['auth']['aws']>) => ({
      connection: { ...defaultConnectionForm(), auth: { mechanism: 'MONGODB-AWS' as const, aws } },
    });
    const saved = { password: 'secret-key', awsSessionToken: 'token' };
    expect(mergeSecrets(saved, {}, settings({ source: 'accessKeys' }))).toEqual(saved);
    expect(mergeSecrets(saved, {}, settings({ source: 'profile', profile: 'prod' }))).toEqual({});
  });

  it('sets, clears and keeps', () => {
    expect(
      mergeSecrets({ password: 'old', sshPassword: 'ssh' }, { password: 'new' }, scramOverSsh),
    ).toEqual({ password: 'new', sshPassword: 'ssh' });
    expect(
      mergeSecrets({ password: 'old', sshPassword: 'ssh' }, { sshPassword: null }, scramOverSsh),
    ).toEqual({ password: 'old' });
  });

  it('drops secrets the profile can no longer use', () => {
    const noSsh: Settings = { connection: scramOverSsh.connection };
    expect(mergeSecrets({ password: 'p', sshPassword: 'ssh' }, {}, noSsh)).toEqual({
      password: 'p',
    });
    const noAuth: Settings = { connection: defaultConnectionForm() };
    expect(mergeSecrets({ password: 'p' }, { password: 'q' }, noAuth)).toEqual({});
  });
});

describe('savedSecretsOf', () => {
  it('reports every kind', () => {
    expect(savedSecretsOf(['password'])).toEqual({
      password: true,
      tlsCertificateKeyFilePassword: false,
      awsSessionToken: false,
      sshPassword: false,
      sshPassphrase: false,
    });
  });
});
