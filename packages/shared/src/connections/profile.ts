// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/**
 * The saved-connection model. A profile never contains secrets: passwords,
 * passphrases and tokens are stored separately (encrypted in the main
 * process) and the renderer only ever learns whether each one is set.
 *
 * The form (`connection`) is the single source of truth. URI mode in the
 * editor is a view over it: a pasted URI is parsed into the form, and the URI
 * shown is built from it, so switching modes never loses data.
 */

export const connectionColors = [
  'none',
  'red',
  'orange',
  'amber',
  'lime',
  'teal',
  'sky',
  'indigo',
  'violet',
  'pink',
  'slate',
] as const;
export type ConnectionColor = (typeof connectionColors)[number];

/**
 * `none` means no credentials. `DEFAULT` lets the server negotiate a SCRAM
 * variant. `PLAIN` is LDAP. `GSSAPI` is Kerberos and `MONGODB-AWS` is AWS IAM.
 */
export const authMechanisms = [
  'none',
  'DEFAULT',
  'SCRAM-SHA-256',
  'SCRAM-SHA-1',
  'MONGODB-X509',
  'PLAIN',
  'GSSAPI',
  'MONGODB-AWS',
] as const;
export type AuthMechanism = (typeof authMechanisms)[number];

/** URI options the form manages itself; they may not appear in `options`. */
export const managedUriOptions = [
  'replicaSet',
  'directConnection',
  'authMechanism',
  'authSource',
  'authMechanismProperties',
  'tls',
  'ssl',
  'tlsCAFile',
  'tlsCertificateKeyFile',
  'tlsCertificateKeyFilePassword',
  'tlsAllowInvalidCertificates',
  'tlsAllowInvalidHostnames',
  'tlsInsecure',
] as const;

const managedOptionKeys = new Set(managedUriOptions.map((key) => key.toLowerCase()));

export function isManagedUriOption(key: string): boolean {
  return managedOptionKeys.has(key.toLowerCase());
}

const NAME_MAX_LENGTH = 200;
const FILE_PATH_MAX_LENGTH = 4096;

/** A hostname, IPv4/IPv6 literal (`[::1]`) or percent-encoded socket path. */
const HostNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[^\s/?#@,]+$/);

const PortSchema = z.number().int().min(1).max(65_535);

const FilePathSchema = z.string().min(1).max(FILE_PATH_MAX_LENGTH);

export const HostSchema = z.strictObject({
  host: HostNameSchema,
  /** Omitted for SRV records and when the default port (27017) applies. */
  port: PortSchema.optional(),
});
export type Host = z.infer<typeof HostSchema>;

/**
 * Where `MONGODB-AWS` gets credentials. `default` is the AWS SDK's chain
 * (environment, SSO cache, web identity, shared config and credentials files,
 * ECS and EC2 roles). `profile` is one named profile from the shared files,
 * including SSO and assume-role profiles. `accessKeys` uses the access key ID
 * in `username`, with the secret access key saved as the `password` secret
 * and an optional `awsSessionToken`.
 */
export const awsCredentialSources = ['default', 'profile', 'accessKeys'] as const;
export type AwsCredentialSource = (typeof awsCredentialSources)[number];

export const AwsAuthSchema = z
  .strictObject({
    source: z.enum(awsCredentialSources),
    profile: z
      .string()
      .trim()
      .max(128)
      .regex(/^[\w.@+=,/-]*$/)
      .optional(),
  })
  .refine((aws) => aws.source !== 'profile' || Boolean(aws.profile), {
    path: ['profile'],
    message: 'Enter the AWS profile name.',
  });
export type AwsAuth = z.infer<typeof AwsAuthSchema>;

/**
 * How `GSSAPI` gets a Kerberos ticket: one the system already holds (`kinit`,
 * or the signed-in Windows user), or by logging in with the `password` secret.
 */
export const kerberosCredentials = ['ticket', 'password'] as const;
export type KerberosCredential = (typeof kerberosCredentials)[number];

export const KerberosAuthSchema = z.strictObject({
  credential: z.enum(kerberosCredentials),
});
export type KerberosAuth = z.infer<typeof KerberosAuthSchema>;

/** The `authMechanismProperties` the Kerberos form offers. */
export const kerberosProperties = [
  'SERVICE_NAME',
  'SERVICE_REALM',
  'SERVICE_HOST',
  'CANONICALIZE_HOST_NAME',
] as const;

/** Values for `CANONICALIZE_HOST_NAME`; the driver also accepts `true` and `false`. */
export const canonicalizeHostNameModes = ['none', 'forward', 'forwardAndReverse'] as const;

export const ConnectionAuthSchema = z.strictObject({
  mechanism: z.enum(authMechanisms),
  username: z.string().max(1024).optional(),
  authSource: z.string().max(255).optional(),
  /**
   * AWS IAM settings. Absent means a URI did not say, and the defaults apply
   * (see `awsCredentialSource` in `@burrowly/core`).
   */
  aws: AwsAuthSchema.optional(),
  /** Kerberos settings. Absent means the defaults apply (an existing ticket). */
  kerberos: KerberosAuthSchema.optional(),
  /**
   * `authMechanismProperties` such as Kerberos `SERVICE_NAME`. The AWS session
   * token is a secret and is never stored here.
   */
  mechanismProperties: z
    .record(
      z
        .string()
        .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)
        .refine((key) => key.toUpperCase() !== 'AWS_SESSION_TOKEN', {
          message: 'The AWS session token is a secret.',
        }),
      z
        .string()
        .max(1024)
        .regex(/^[^,:]*$/),
    )
    .optional(),
});
export type ConnectionAuth = z.infer<typeof ConnectionAuthSchema>;

/** `default` leaves TLS to the driver (on for SRV, off otherwise). */
export const tlsModes = ['default', 'on', 'off'] as const;
export type TlsMode = (typeof tlsModes)[number];

export const ConnectionTlsSchema = z.strictObject({
  mode: z.enum(tlsModes),
  caFile: FilePathSchema.optional(),
  certificateKeyFile: FilePathSchema.optional(),
  allowInvalidCertificates: z.boolean(),
  allowInvalidHostnames: z.boolean(),
});
export type ConnectionTls = z.infer<typeof ConnectionTlsSchema>;

export const UriOptionKeySchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
  .refine((key) => !isManagedUriOption(key), { message: 'This option is set by the form.' });

export const ConnectionFormSchema = z
  .strictObject({
    scheme: z.enum(['mongodb', 'mongodb+srv']),
    hosts: z.array(HostSchema).min(1).max(64),
    defaultDatabase: z.string().max(64).optional(),
    replicaSet: z.string().max(255).optional(),
    directConnection: z.boolean().optional(),
    auth: ConnectionAuthSchema,
    tls: ConnectionTlsSchema,
    /**
     * Any other URI options (readPreference, appName...), passed through
     * verbatim and in order. A list, not a map, because some options repeat.
     */
    options: z
      .array(z.strictObject({ key: UriOptionKeySchema, value: z.string().max(4096) }))
      .max(128),
  })
  .superRefine((form, ctx) => {
    if (form.scheme !== 'mongodb+srv') return;
    if (form.hosts.length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['hosts'], message: 'SRV takes exactly one host.' });
    } else if (form.hosts[0]?.port !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['hosts', 0, 'port'], message: 'SRV takes no port.' });
    }
  });
export type ConnectionForm = z.infer<typeof ConnectionFormSchema>;

export const sshAuthMethods = ['password', 'privateKey', 'agent'] as const;
export type SshAuthMethod = (typeof sshAuthMethods)[number];

/** An SSH host key fingerprint as OpenSSH prints it: `SHA256:<base64>`. */
export const SshHostKeyFingerprintSchema = z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}=?$/);

export const SshTunnelSchema = z.strictObject({
  host: HostNameSchema,
  port: PortSchema,
  username: z.string().min(1).max(255),
  authMethod: z.enum(sshAuthMethods),
  privateKeyFile: FilePathSchema.optional(),
  /** Pinned host key; set on first successful connect. */
  hostKeyFingerprint: SshHostKeyFingerprintSchema.optional(),
});
export type SshTunnel = z.infer<typeof SshTunnelSchema>;

export const ConnectionProfileSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1).max(NAME_MAX_LENGTH),
  /** Slash-separated folder path, e.g. `Production/EU`. Empty means top level. */
  folder: z.string().trim().max(NAME_MAX_LENGTH),
  color: z.enum(connectionColors),
  /** Blocks every write from the UI for this connection. */
  readOnly: z.boolean(),
  /** Keeps the queries run on this connection in its query history. Absent in older files. */
  rememberHistory: z.boolean().default(true),
  /** Which editor mode the user last used; does not change what is stored. */
  editorMode: z.enum(['uri', 'form']),
  connection: ConnectionFormSchema,
  /** Present when the connection goes through an SSH tunnel. */
  ssh: SshTunnelSchema.optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ConnectionProfile = z.infer<typeof ConnectionProfileSchema>;

/** Every secret a profile can have. Stored encrypted, never sent to the renderer. */
export const secretKinds = [
  'password',
  'tlsCertificateKeyFilePassword',
  'awsSessionToken',
  'sshPassword',
  'sshPassphrase',
] as const;
export type SecretKind = (typeof secretKinds)[number];

export type ConnectionSecrets = Partial<Record<SecretKind, string>>;

const SecretValueSchema = z.string().min(1).max(16_384);

export const ConnectionSecretsSchema = z.strictObject(
  Object.fromEntries(secretKinds.map((kind) => [kind, SecretValueSchema.optional()])) as Record<
    SecretKind,
    z.ZodOptional<typeof SecretValueSchema>
  >,
);

/** What the renderer may know about secrets: only whether each one is saved. */
export const SavedSecretsSchema = z.strictObject(
  Object.fromEntries(secretKinds.map((kind) => [kind, z.boolean()])) as Record<
    SecretKind,
    z.ZodBoolean
  >,
);
export type SavedSecrets = z.infer<typeof SavedSecretsSchema>;

/**
 * A change to saved secrets: a string sets the secret, `null` clears it, and
 * an absent key keeps whatever is saved.
 */
export const SecretUpdatesSchema = z.strictObject(
  Object.fromEntries(
    secretKinds.map((kind) => [kind, SecretValueSchema.nullable().optional()]),
  ) as Record<SecretKind, z.ZodOptional<z.ZodNullable<typeof SecretValueSchema>>>,
);
export type SecretUpdates = z.infer<typeof SecretUpdatesSchema>;

/** A profile as the editor submits it: the store assigns the id (when new) and timestamps. */
export const ConnectionDraftSchema = ConnectionProfileSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({ id: z.uuid().optional() });
export type ConnectionDraft = z.infer<typeof ConnectionDraftSchema>;

export const StoredConnectionSchema = z.object({
  profile: ConnectionProfileSchema,
  savedSecrets: SavedSecretsSchema,
});
export type StoredConnection = z.infer<typeof StoredConnectionSchema>;

/**
 * How well secrets are protected on this machine. `weak` is Linux without a
 * keyring, where Electron falls back to a hard-coded key: secrets are saved,
 * but the UI must warn. `unavailable` means secrets cannot be saved at all.
 */
export const secretStorageStatuses = ['secure', 'weak', 'unavailable'] as const;
export type SecretStorageStatus = (typeof secretStorageStatuses)[number];

/** A fresh form for `mongodb://localhost:27017`. */
export function defaultConnectionForm(): ConnectionForm {
  return {
    scheme: 'mongodb',
    hosts: [{ host: 'localhost', port: 27_017 }],
    auth: { mechanism: 'none' },
    tls: { mode: 'default', allowInvalidCertificates: false, allowInvalidHostnames: false },
    options: [],
  };
}
