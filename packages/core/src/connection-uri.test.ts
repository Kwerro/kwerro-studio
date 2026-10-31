// SPDX-License-Identifier: GPL-3.0-or-later

import { ConnectionString } from 'mongodb-connection-string-url';
import { describe, expect, it } from 'vitest';
import { defaultConnectionForm, type ConnectionForm } from '@burrowly/shared';
import { ConnectionUriError, formToUri, uriToForm, type UriSecrets } from './connection-uri';

function expectUriError(uri: string, code: ConnectionUriError['code']): ConnectionUriError {
  try {
    uriToForm(uri);
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ConnectionUriError);
    expect((error as ConnectionUriError).code).toBe(code);
    return error as ConnectionUriError;
  }
  throw new Error('expected uriToForm to throw');
}

describe('uriToForm', () => {
  it('parses a plain local URI', () => {
    expect(uriToForm('mongodb://localhost:27017')).toEqual({
      form: defaultConnectionForm(),
      secrets: {},
    });
  });

  it('splits the password out of the form', () => {
    const { form, secrets } = uriToForm(
      'mongodb://alice:s3cret@db.example.com/app?authSource=admin',
    );
    expect(form.auth).toEqual({ mechanism: 'DEFAULT', username: 'alice', authSource: 'admin' });
    expect(form.defaultDatabase).toBe('app');
    expect(secrets).toEqual({ password: 's3cret' });
    expect(JSON.stringify(form)).not.toContain('s3cret');
  });

  it('decodes percent-encoded credentials', () => {
    const { form, secrets } = uriToForm('mongodb://us%40er:p%40ss%3Aw%2Frd%25@h');
    expect(form.auth.username).toBe('us@er');
    expect(secrets.password).toBe('p@ss:w/rd%');
  });

  it('parses replica sets, IPv6 hosts and SRV records', () => {
    const replicaSet = uriToForm('mongodb://a:27017,[::1]:27018,c/?replicaSet=rs0');
    expect(replicaSet.form.hosts).toEqual([
      { host: 'a', port: 27_017 },
      { host: '[::1]', port: 27_018 },
      { host: 'c' },
    ]);
    expect(replicaSet.form.replicaSet).toBe('rs0');

    const srv = uriToForm('mongodb+srv://cluster0.example.net/?retryWrites=true&w=majority');
    expect(srv.form.scheme).toBe('mongodb+srv');
    expect(srv.form.hosts).toEqual([{ host: 'cluster0.example.net' }]);
    expect(srv.form.options).toEqual([
      { key: 'retryWrites', value: 'true' },
      { key: 'w', value: 'majority' },
    ]);
  });

  it('maps TLS options, including the tlsInsecure and ssl aliases', () => {
    const { form, secrets } = uriToForm(
      'mongodb://h/?ssl=true&tlsCAFile=%2Fcerts%2Fca%20one.pem&tlsCertificateKeyFile=%2Fk.pem' +
        '&tlsCertificateKeyFilePassword=kp&tlsInsecure=true',
    );
    expect(form.tls).toEqual({
      mode: 'on',
      caFile: '/certs/ca one.pem',
      certificateKeyFile: '/k.pem',
      allowInvalidCertificates: true,
      allowInvalidHostnames: true,
    });
    expect(secrets).toEqual({ tlsCertificateKeyFilePassword: 'kp' });
  });

  it('keeps the AWS session token out of the form and other properties in it', () => {
    const { form, secrets } = uriToForm(
      'mongodb://h/?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:tok,X:1',
    );
    expect(form.auth).toEqual({
      mechanism: 'MONGODB-AWS',
      mechanismProperties: { X: '1' },
      aws: { source: 'accessKeys' },
    });
    expect(secrets).toEqual({ awsSessionToken: 'tok' });
  });

  it('reads access keys from an older AWS URI into the form and secrets', () => {
    const { form, secrets } = uriToForm(
      'mongodb://AKIAEXAMPLE:s%2Fecret@h/?authMechanism=MONGODB-AWS&authSource=%24external',
    );
    expect(form.auth).toEqual({
      mechanism: 'MONGODB-AWS',
      username: 'AKIAEXAMPLE',
      authSource: '$external',
      aws: { source: 'accessKeys' },
    });
    expect(secrets).toEqual({ password: 's/ecret' });
  });

  it('leaves the AWS source unset when the URI carries no credentials', () => {
    const { form, secrets } = uriToForm('mongodb+srv://c.example.net/?authMechanism=MONGODB-AWS');
    expect(form.auth).toEqual({ mechanism: 'MONGODB-AWS' });
    expect(secrets).toEqual({});
  });

  it('reads Kerberos options, and a password only when the URI has one', () => {
    const ticket = uriToForm(
      'mongodb://alice%40EXAMPLE.COM@h/?authMechanism=GSSAPI' +
        '&authMechanismProperties=SERVICE_NAME:mongo,SERVICE_REALM:EXAMPLE.COM,CANONICALIZE_HOST_NAME:forward',
    );
    expect(ticket.form.auth).toEqual({
      mechanism: 'GSSAPI',
      username: 'alice@EXAMPLE.COM',
      mechanismProperties: {
        SERVICE_NAME: 'mongo',
        SERVICE_REALM: 'EXAMPLE.COM',
        CANONICALIZE_HOST_NAME: 'forward',
      },
    });
    expect(ticket.secrets).toEqual({});

    const password = uriToForm('mongodb://alice%40EXAMPLE.COM:pw@h/?authMechanism=GSSAPI');
    expect(password.form.auth.kerberos).toEqual({ credential: 'password' });
    expect(password.secrets).toEqual({ password: 'pw' });
  });

  it('accepts option names in any case', () => {
    const { form } = uriToForm('mongodb://u@h/?AUTHSOURCE=admin&authmechanism=scram-sha-256');
    expect(form.auth).toEqual({ mechanism: 'SCRAM-SHA-256', username: 'u', authSource: 'admin' });
  });

  it('keeps repeated options in order', () => {
    const { form } = uriToForm(
      'mongodb://h/?readPreference=secondary&readPreferenceTags=dc:ny&readPreferenceTags=',
    );
    expect(form.options).toEqual([
      { key: 'readPreference', value: 'secondary' },
      { key: 'readPreferenceTags', value: 'dc:ny' },
      { key: 'readPreferenceTags', value: '' },
    ]);
  });

  it.each([
    ['a foreign scheme', 'http://u:secret@h/', 'INVALID_SCHEME'],
    ['an SRV URI with a port', 'mongodb+srv://h:27017/', 'INVALID_SRV'],
    ['an SRV URI with two hosts', 'mongodb+srv://a,b/', 'INVALID_SRV'],
    ['an out-of-range port', 'mongodb://h:70000/', 'INVALID_HOST'],
    ['a non-boolean flag', 'mongodb://h/?tls=yes', 'INVALID_OPTION'],
    [
      'an unsupported mechanism',
      'mongodb://h/?authMechanism=MONGODB-OIDC',
      'UNSUPPORTED_AUTH_MECHANISM',
    ],
    ['bad percent-encoding', 'mongodb://u:%E0%A4%A@h/', 'INVALID_URI'],
  ] as const)('rejects %s', (_label, uri, code) => {
    expectUriError(uri, code);
  });

  it('never puts the URI or its secrets in an error message', () => {
    const error = expectUriError('http://alice:hunter2@h/', 'INVALID_SCHEME');
    expect(error.message).not.toContain('hunter2');
    expect(error.message).not.toContain('alice');
  });
});

describe('formToUri', () => {
  const scram: ConnectionForm = {
    ...defaultConnectionForm(),
    hosts: [
      { host: 'a', port: 27_017 },
      { host: 'b', port: 27_018 },
    ],
    replicaSet: 'rs0',
    defaultDatabase: 'app',
    auth: { mechanism: 'SCRAM-SHA-256', username: 'alice', authSource: 'admin' },
    options: [{ key: 'appName', value: 'Burrowly' }],
  };

  it('leaves credentials out unless secrets are passed', () => {
    expect(formToUri(scram)).toBe(
      'mongodb://alice@a:27017,b:27018/app?replicaSet=rs0&authSource=admin' +
        '&authMechanism=SCRAM-SHA-256&appName=Burrowly',
    );
    expect(formToUri(scram, { secrets: { password: 'p@ss%' } })).toContain(
      'mongodb://alice:p%40ss%25@a:27017',
    );
  });

  it('drops credentials and auth options when the mechanism is none', () => {
    const form: ConnectionForm = { ...scram, auth: { mechanism: 'none', username: 'alice' } };
    expect(formToUri(form, { secrets: { password: 'x' } })).toBe(
      'mongodb://a:27017,b:27018/app?replicaSet=rs0&appName=Burrowly',
    );
  });

  it('never sends a password with X.509', () => {
    const form: ConnectionForm = {
      ...defaultConnectionForm(),
      auth: { mechanism: 'MONGODB-X509', username: 'CN=client,OU=eng' },
      tls: { ...defaultConnectionForm().tls, mode: 'on', certificateKeyFile: '/c.pem' },
    };
    const uri = formToUri(form, { secrets: { password: 'nope' } });
    expect(uri).not.toContain('nope');
    expect(uriToForm(uri).form.auth.username).toBe('CN=client,OU=eng');
  });

  it('omits TLS file options when TLS is off', () => {
    const form: ConnectionForm = {
      ...defaultConnectionForm(),
      tls: {
        mode: 'off',
        caFile: '/ca.pem',
        allowInvalidCertificates: true,
        allowInvalidHostnames: false,
      },
    };
    expect(formToUri(form)).toBe('mongodb://localhost:27017/?tls=false');
  });
});

describe('formToUri for AWS and Kerberos', () => {
  const aws = (auth: Partial<ConnectionForm['auth']>): ConnectionForm => ({
    ...defaultConnectionForm(),
    auth: { mechanism: 'MONGODB-AWS', ...auth },
  });
  const kerberos = (auth: Partial<ConnectionForm['auth']>): ConnectionForm => ({
    ...defaultConnectionForm(),
    auth: { mechanism: 'GSSAPI', username: 'alice@EXAMPLE.COM', ...auth },
  });

  it('never puts AWS credentials in the URI, even when secrets are passed', () => {
    const uri = formToUri(
      aws({
        username: 'AKIAEXAMPLE',
        aws: { source: 'accessKeys' },
        mechanismProperties: { X: '1' },
      }),
      { secrets: { password: 'secret-key', awsSessionToken: 'session-token' } },
    );
    expect(uri).toBe(
      'mongodb://localhost:27017/?authMechanism=MONGODB-AWS&authMechanismProperties=X%3A1',
    );
    expect(uri).not.toMatch(/AKIA|secret-key|session-token/);
  });

  it('leaves the AWS profile name out of the URI', () => {
    const uri = formToUri(aws({ aws: { source: 'profile', profile: 'prod' } }));
    expect(uri).toBe('mongodb://localhost:27017/?authMechanism=MONGODB-AWS');
  });

  it('sends a Kerberos password only in password mode', () => {
    const secrets = { password: 'pw' };
    expect(formToUri(kerberos({}), { secrets })).toBe(
      'mongodb://alice%40EXAMPLE.COM@localhost:27017/?authMechanism=GSSAPI',
    );
    expect(formToUri(kerberos({ kerberos: { credential: 'password' } }), { secrets })).toBe(
      'mongodb://alice%40EXAMPLE.COM:pw@localhost:27017/?authMechanism=GSSAPI',
    );
  });

  it('writes Kerberos properties in order', () => {
    const uri = formToUri(
      kerberos({
        mechanismProperties: {
          SERVICE_NAME: 'mongo',
          SERVICE_REALM: 'EXAMPLE.COM',
          CANONICALIZE_HOST_NAME: 'forwardAndReverse',
        },
      }),
    );
    expect(new ConnectionString(uri).searchParams.get('authMechanismProperties')).toBe(
      'SERVICE_NAME:mongo,SERVICE_REALM:EXAMPLE.COM,CANONICALIZE_HOST_NAME:forwardAndReverse',
    );
  });
});

describe('round trip', () => {
  it.each([
    ['local', 'mongodb://localhost:27017', {}],
    [
      'replica set with credentials',
      'mongodb://alice:pw@a:1,b:2/db?replicaSet=rs&authSource=admin&readPreference=nearest',
      { password: 'pw' },
    ],
    ['SRV', 'mongodb+srv://u:p@cluster0.example.net/?retryWrites=true', { password: 'p' }],
    [
      'Kerberos',
      'mongodb://user%40EXAMPLE.COM@h/?authMechanism=GSSAPI&authMechanismProperties=SERVICE_NAME:mongo',
      {},
    ],
    ['AWS', 'mongodb+srv://c.example.net/?authMechanism=MONGODB-AWS&authSource=%24external', {}],
    [
      'Kerberos with a password',
      'mongodb://user%40EXAMPLE.COM:pw@h/?authMechanism=GSSAPI&authMechanismProperties=SERVICE_REALM:EXAMPLE.COM',
      { password: 'pw' },
    ],
    [
      'TLS client certificate',
      'mongodb://h/?tls=true&tlsCAFile=%2Fa%20b%2Fca.pem&tlsCertificateKeyFile=%2Fk.pem&tlsCertificateKeyFilePassword=kp',
      { tlsCertificateKeyFilePassword: 'kp' },
    ],
  ] satisfies [string, string, UriSecrets][])(
    'preserves a %s URI',
    (_label, uri, expectedSecrets) => {
      const first = uriToForm(uri);
      expect(first.secrets).toEqual(expectedSecrets);
      const rebuilt = formToUri(first.form, { secrets: first.secrets });
      expect(uriToForm(rebuilt)).toEqual(first);
    },
  );
});
