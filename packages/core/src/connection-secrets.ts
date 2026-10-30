// SPDX-License-Identifier: GPL-3.0-or-later

import {
  secretKinds,
  type AwsCredentialSource,
  type ConnectionAuth,
  type ConnectionProfile,
  type ConnectionSecrets,
  type KerberosCredential,
  type SavedSecrets,
  type SecretKind,
  type SecretUpdates,
} from '@burrowly/shared';

/** Where `MONGODB-AWS` gets credentials; the SDK's default chain unless set. */
export function awsCredentialSource(auth: Pick<ConnectionAuth, 'aws'>): AwsCredentialSource {
  return auth.aws?.source ?? 'default';
}

/** How `GSSAPI` gets a ticket; an existing one unless set. */
export function kerberosCredential(auth: Pick<ConnectionAuth, 'kerberos'>): KerberosCredential {
  return auth.kerberos?.credential ?? 'ticket';
}

/** Whether the auth settings use the `password` secret (for AWS, the secret access key). */
function usesPassword(auth: ConnectionAuth): boolean {
  switch (auth.mechanism) {
    case 'none':
    case 'MONGODB-X509':
      return false;
    case 'MONGODB-AWS':
      return awsCredentialSource(auth) === 'accessKeys';
    case 'GSSAPI':
      return kerberosCredential(auth) === 'password';
    default:
      return true;
  }
}

/** Which secrets a profile can use, given its auth, TLS and SSH settings. */
export function applicableSecretKinds(
  profile: Pick<ConnectionProfile, 'connection' | 'ssh'>,
): Set<SecretKind> {
  const kinds = new Set<SecretKind>();
  const { auth, tls } = profile.connection;
  if (usesPassword(auth)) kinds.add('password');
  if (auth.mechanism === 'MONGODB-AWS' && awsCredentialSource(auth) === 'accessKeys') {
    kinds.add('awsSessionToken');
  }
  if (tls.mode !== 'off' && tls.certificateKeyFile) kinds.add('tlsCertificateKeyFilePassword');
  if (profile.ssh?.authMethod === 'password') kinds.add('sshPassword');
  if (profile.ssh?.authMethod === 'privateKey') kinds.add('sshPassphrase');
  return kinds;
}

/**
 * Applies updates (string sets, `null` clears, absent keeps) and drops any
 * secret the profile can no longer use, so a removed SSH tunnel does not
 * leave its password behind.
 */
export function mergeSecrets(
  current: ConnectionSecrets,
  updates: SecretUpdates,
  profile: Pick<ConnectionProfile, 'connection' | 'ssh'>,
): ConnectionSecrets {
  const applicable = applicableSecretKinds(profile);
  const merged: ConnectionSecrets = {};
  for (const kind of secretKinds) {
    if (!applicable.has(kind)) continue;
    const update = updates[kind];
    const value = update === undefined ? current[kind] : update;
    if (value) merged[kind] = value;
  }
  return merged;
}

export function savedSecretsOf(kinds: Iterable<SecretKind>): SavedSecrets {
  const present = new Set(kinds);
  return Object.fromEntries(secretKinds.map((kind) => [kind, present.has(kind)])) as SavedSecrets;
}
