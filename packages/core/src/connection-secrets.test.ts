// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { defaultConnectionForm, type ConnectionProfile } from '@burrowly/shared';
import { applicableSecretKinds, mergeSecrets, savedSecretsOf } from './connection-secrets';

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

describe('mergeSecrets', () => {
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
