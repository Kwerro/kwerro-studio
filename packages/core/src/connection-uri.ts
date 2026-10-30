// SPDX-License-Identifier: GPL-3.0-or-later

import { ConnectionString } from 'mongodb-connection-string-url';
import {
  ConnectionFormSchema,
  authMechanisms,
  type AuthMechanism,
  type ConnectionForm,
  type ConnectionSecrets,
  type Host,
} from '@burrowly/shared';
import { applicableSecretKinds } from './connection-secrets';

/**
 * Conversion between connection-string URIs and the connection form. Parsing
 * splits secrets (password, AWS session token, TLS key password) out of the
 * form, so a pasted URI never leaves its credentials in a saved profile.
 */

export type ConnectionUriErrorCode =
  | 'INVALID_SCHEME'
  | 'INVALID_SRV'
  | 'INVALID_HOST'
  | 'INVALID_OPTION'
  | 'UNSUPPORTED_AUTH_MECHANISM'
  | 'INVALID_URI';

/** A parse failure. The message is safe to show and to log: it never contains the URI. */
export class ConnectionUriError extends Error {
  readonly code: ConnectionUriErrorCode;
  /** The URI option involved, when there is one. Option names are not secret. */
  readonly option: string | undefined;

  constructor(code: ConnectionUriErrorCode, message: string, option?: string) {
    super(message);
    this.name = 'ConnectionUriError';
    this.code = code;
    this.option = option;
  }
}

/** The secrets a URI can carry. SSH secrets never appear in one. */
export type UriSecrets = Pick<
  ConnectionSecrets,
  'password' | 'awsSessionToken' | 'tlsCertificateKeyFilePassword'
>;

export interface ParsedConnectionUri {
  form: ConnectionForm;
  secrets: UriSecrets;
}

function formatHost({ host, port }: Host): string {
  return port === undefined ? host : `${host}:${port}`;
}

function parseHost(value: string): Host {
  // IPv6 literals keep their brackets: `[::1]:27018`.
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(value);
  const host = match?.[1];
  if (!host) throw new ConnectionUriError('INVALID_HOST', 'A host in the URI is not valid.');
  const portText = match[2];
  if (portText === undefined) return { host };
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new ConnectionUriError('INVALID_HOST', 'A port in the URI is not valid.');
  }
  return { host, port };
}

function parseBoolean(key: string, value: string): boolean {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new ConnectionUriError('INVALID_OPTION', `The option ${key} must be true or false.`, key);
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ConnectionUriError('INVALID_URI', 'The URI contains invalid percent-encoding.');
  }
}

function toAuthMechanism(value: string): AuthMechanism {
  const mechanism = authMechanisms.find(
    (candidate) => candidate !== 'none' && candidate.toLowerCase() === value.toLowerCase(),
  );
  if (!mechanism) {
    throw new ConnectionUriError(
      'UNSUPPORTED_AUTH_MECHANISM',
      'This authentication mechanism is not supported yet.',
      'authMechanism',
    );
  }
  return mechanism;
}

/** Parses `KEY:value,KEY:value`. */
function parseMechanismProperties(value: string): Map<string, string> {
  const properties = new Map<string, string>();
  for (const pair of value.split(',')) {
    if (pair === '') continue;
    const separator = pair.indexOf(':');
    if (separator <= 0) {
      throw new ConnectionUriError(
        'INVALID_OPTION',
        'The option authMechanismProperties is not valid.',
        'authMechanismProperties',
      );
    }
    properties.set(pair.slice(0, separator), pair.slice(separator + 1));
  }
  return properties;
}

function openConnectionString(uri: string): ConnectionString {
  try {
    return new ConnectionString(uri.trim());
  } catch (error: unknown) {
    // The library's messages can quote the URI, so only its meaning is kept.
    const message = error instanceof Error ? error.message : '';
    if (/scheme/i.test(message)) {
      throw new ConnectionUriError(
        'INVALID_SCHEME',
        'The URI must start with mongodb:// or mongodb+srv://.',
      );
    }
    if (/srv/i.test(message)) {
      throw new ConnectionUriError(
        'INVALID_SRV',
        'A mongodb+srv:// URI takes exactly one host name and no port.',
      );
    }
    throw new ConnectionUriError('INVALID_URI', 'The URI is not a valid connection string.');
  }
}

/** Parses a connection string into a form plus the secrets it contained. */
export function uriToForm(uri: string): ParsedConnectionUri {
  const parsed = openConnectionString(uri);
  const secrets: UriSecrets = {};

  const username = parsed.username ? decode(parsed.username) : undefined;
  const password = parsed.password ? decode(parsed.password) : undefined;
  if (password) secrets.password = password;

  const database = decode(parsed.pathname.replace(/^\//, ''));
  const form: ConnectionForm = {
    scheme: parsed.isSRV ? 'mongodb+srv' : 'mongodb',
    hosts: parsed.hosts.map(parseHost),
    ...(database ? { defaultDatabase: database } : {}),
    auth: { mechanism: 'none' },
    tls: { mode: 'default', allowInvalidCertificates: false, allowInvalidHostnames: false },
    options: [],
  };

  let mechanism: AuthMechanism | undefined;
  let mechanismProperties: Map<string, string> | undefined;

  for (const [key, value] of parsed.searchParams) {
    switch (key.toLowerCase()) {
      case 'replicaset':
        form.replicaSet = value;
        break;
      case 'directconnection':
        form.directConnection = parseBoolean(key, value);
        break;
      case 'authsource':
        form.auth.authSource = value;
        break;
      case 'authmechanism':
        mechanism = toAuthMechanism(value);
        break;
      case 'authmechanismproperties':
        mechanismProperties = parseMechanismProperties(value);
        break;
      case 'tls':
      case 'ssl':
        form.tls.mode = parseBoolean(key, value) ? 'on' : 'off';
        break;
      case 'tlscafile':
        form.tls.caFile = value;
        break;
      case 'tlscertificatekeyfile':
        form.tls.certificateKeyFile = value;
        break;
      case 'tlscertificatekeyfilepassword':
        secrets.tlsCertificateKeyFilePassword = value;
        break;
      case 'tlsallowinvalidcertificates':
        form.tls.allowInvalidCertificates = parseBoolean(key, value);
        break;
      case 'tlsallowinvalidhostnames':
        form.tls.allowInvalidHostnames = parseBoolean(key, value);
        break;
      case 'tlsinsecure':
        if (parseBoolean(key, value)) {
          form.tls.allowInvalidCertificates = true;
          form.tls.allowInvalidHostnames = true;
        }
        break;
      default:
        form.options.push({ key, value });
    }
  }

  form.auth.mechanism = mechanism ?? (username ? 'DEFAULT' : 'none');
  if (username) form.auth.username = username;

  if (mechanismProperties) {
    const awsSessionToken = mechanismProperties.get('AWS_SESSION_TOKEN');
    if (awsSessionToken) secrets.awsSessionToken = awsSessionToken;
    mechanismProperties.delete('AWS_SESSION_TOKEN');
    if (mechanismProperties.size > 0) {
      form.auth.mechanismProperties = Object.fromEntries(mechanismProperties);
    }
  }

  // A URI only shows these settings through the credentials it carries. When
  // it carries none, they stay unset so an editor can keep its own choice.
  if (form.auth.mechanism === 'MONGODB-AWS' && (username || password || secrets.awsSessionToken)) {
    // Older drivers took access keys in the URI; this one takes them from the form.
    form.auth.aws = { source: 'accessKeys' };
  }
  if (form.auth.mechanism === 'GSSAPI' && password) {
    form.auth.kerberos = { credential: 'password' };
  }

  const validated = ConnectionFormSchema.safeParse(form);
  if (!validated.success) {
    const issue = validated.error.issues[0];
    const code = issue?.path[0] === 'hosts' ? 'INVALID_HOST' : 'INVALID_URI';
    throw new ConnectionUriError(code, 'The URI is not a valid connection string.');
  }
  return { form: validated.data, secrets };
}

export interface FormToUriOptions {
  /**
   * Secrets to embed. Omit them for a URI that is safe to display or copy;
   * pass them only when handing the URI to the driver.
   */
  secrets?: UriSecrets;
}

/**
 * Builds a connection string from a form. Without `secrets`, the result holds
 * no credentials.
 *
 * AWS credentials never go in the URI, even with `secrets`: the driver refuses
 * them there and takes them from a credential provider instead.
 */
export function formToUri(form: ConnectionForm, { secrets = {} }: FormToUriOptions = {}): string {
  const uri = new ConnectionString(`${form.scheme}://placeholder`);
  uri.hosts = form.hosts.map(formatHost);

  const { auth, tls } = form;
  const usesCredentials = auth.mechanism !== 'none';
  const isAws = auth.mechanism === 'MONGODB-AWS';

  // Pre-encode: the URL setters leave `%` alone, which would corrupt values containing it.
  if (usesCredentials && auth.username && !isAws) {
    uri.username = encodeURIComponent(auth.username);
    if (secrets.password && applicableSecretKinds({ connection: form }).has('password')) {
      uri.password = encodeURIComponent(secrets.password);
    }
  }
  if (form.defaultDatabase) uri.pathname = `/${encodeURIComponent(form.defaultDatabase)}`;

  const params = uri.searchParams;
  if (form.replicaSet) params.set('replicaSet', form.replicaSet);
  if (form.directConnection !== undefined) {
    params.set('directConnection', String(form.directConnection));
  }

  if (usesCredentials) {
    if (auth.authSource) params.set('authSource', auth.authSource);
    if (auth.mechanism !== 'DEFAULT') params.set('authMechanism', auth.mechanism);
    const properties = Object.entries(auth.mechanismProperties ?? {});
    if (properties.length > 0) {
      params.set(
        'authMechanismProperties',
        properties.map(([key, value]) => `${key}:${value}`).join(','),
      );
    }
  }

  if (tls.mode !== 'default') params.set('tls', String(tls.mode === 'on'));
  if (tls.mode !== 'off') {
    if (tls.caFile) params.set('tlsCAFile', tls.caFile);
    if (tls.certificateKeyFile) {
      params.set('tlsCertificateKeyFile', tls.certificateKeyFile);
      if (secrets.tlsCertificateKeyFilePassword) {
        params.set('tlsCertificateKeyFilePassword', secrets.tlsCertificateKeyFilePassword);
      }
    }
    if (tls.allowInvalidCertificates) params.set('tlsAllowInvalidCertificates', 'true');
    if (tls.allowInvalidHostnames) params.set('tlsAllowInvalidHostnames', 'true');
  }

  for (const { key, value } of form.options) params.append(key, value);

  return uri.toString();
}
