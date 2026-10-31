// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { ConnectionDraftSchema, SecretUpdatesSchema, SshHostKeyFingerprintSchema } from './profile';

/**
 * Live connection state, pushed from the main process whenever it changes.
 * `reconnecting` means the driver lost every server and is retrying on its
 * own; the connection returns to `connected` without user action.
 */
export const connectionStatuses = [
  'disconnected',
  'connecting',
  'connected',
  'reconnecting',
  'error',
] as const;
export type ConnectionStatus = (typeof connectionStatuses)[number];

/**
 * Why a connection failed. The renderer turns each code into an actionable,
 * translated message; `detail` is the redacted technical reason for the
 * "show details" view and logs.
 */
export const connectionErrorCodes = [
  'AUTH_FAILED',
  'HOST_NOT_FOUND',
  'CONNECTION_REFUSED',
  'TIMEOUT',
  'TLS_FAILED',
  'TLS_FILE_NOT_FOUND',
  'SSH_FAILED',
  'SSH_AUTH_FAILED',
  'SSH_KEY_FILE_NOT_FOUND',
  'SSH_HOST_KEY_MISMATCH',
  'MISSING_SECRET',
  /** MONGODB-AWS found no credentials: none in the chain, or no such profile. */
  'AWS_CREDENTIALS_NOT_FOUND',
  /** MONGODB-AWS uses an SSO profile whose session has expired or was never started. */
  'AWS_SSO_LOGIN_REQUIRED',
  /** The server does not offer the chosen mechanism (e.g. Kerberos on a community server). */
  'AUTH_MECHANISM_UNAVAILABLE',
  /** GSSAPI was chosen but the Kerberos module cannot load; `detail` is a `KerberosUnavailableReason`. */
  'KERBEROS_UNAVAILABLE',
  /** The Kerberos library refused: no or expired ticket, unknown principal or service, KDC unreachable. */
  'KERBEROS_FAILED',
  /** Kerberos password sign-in was chosen on a platform that supports only tickets (macOS, Linux). */
  'KERBEROS_PASSWORD_UNSUPPORTED',
  'INVALID_CONFIGURATION',
  'CANCELLED',
  'UNKNOWN',
] as const;
export type ConnectionErrorCode = (typeof connectionErrorCodes)[number];

export const ConnectionErrorSchema = z.object({
  code: z.enum(connectionErrorCodes),
  detail: z.string().max(2_000).optional(),
});
export type ConnectionError = z.infer<typeof ConnectionErrorSchema>;

export const topologyKinds = [
  'standalone',
  'replicaSet',
  'sharded',
  'loadBalanced',
  'unknown',
] as const;

export const ServerInfoSchema = z.object({
  version: z.string(),
  topology: z.enum(topologyKinds),
});
export type ServerInfo = z.infer<typeof ServerInfoSchema>;

export const ConnectionStateSchema = z.object({
  id: z.uuid(),
  status: z.enum(connectionStatuses),
  error: ConnectionErrorSchema.optional(),
  server: ServerInfoSchema.optional(),
});
export type ConnectionState = z.infer<typeof ConnectionStateSchema>;

export const TestConnectionRequestSchema = z.strictObject({
  /** Chosen by the renderer so it can cancel the test while it runs. */
  testId: z.uuid(),
  /** The editor's current, possibly unsaved, settings. */
  profile: ConnectionDraftSchema,
  /** Changes on top of the saved secrets (when `profile.id` is set). */
  secrets: SecretUpdatesSchema,
});
export type TestConnectionRequest = z.infer<typeof TestConnectionRequestSchema>;

export const TestConnectionResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    server: ServerInfoSchema,
    latencyMs: z.number().nonnegative(),
    /** The SSH server's host key, so the editor can pin it when saving. */
    sshHostKeyFingerprint: SshHostKeyFingerprintSchema.optional(),
  }),
  z.object({ ok: z.literal(false), error: ConnectionErrorSchema }),
]);
export type TestConnectionResult = z.infer<typeof TestConnectionResultSchema>;

/**
 * Why the Kerberos module could not load: the build does not include it (e.g.
 * Windows on Arm), the system GSSAPI library is missing (Linux), or it failed
 * for another reason.
 */
export const kerberosUnavailableReasons = [
  'notInstalled',
  'systemLibraryMissing',
  'loadFailed',
] as const;
export type KerberosUnavailableReason = (typeof kerberosUnavailableReasons)[number];

/** Which optional sign-in methods work on this computer, so the editor can say so up front. */
export const AuthSupportSchema = z.object({
  kerberos: z.object({
    available: z.boolean(),
    reason: z.enum(kerberosUnavailableReasons).optional(),
    /** Signing in with a principal's password; Windows only. Elsewhere a ticket from `kinit` is needed. */
    passwordSignIn: z.boolean(),
  }),
});
export type AuthSupport = z.infer<typeof AuthSupportSchema>;
