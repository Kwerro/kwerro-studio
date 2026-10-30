// SPDX-License-Identifier: GPL-3.0-or-later

import type {
  ConnectionError,
  ConnectionErrorCode,
  ConnectionStatus,
  SecretKind,
} from '@burrowly/shared';
import type { MessageKey } from '../i18n';

/** What went wrong and what to do about it, for each error code. */
const errorMessages: Record<ConnectionErrorCode, { title: MessageKey; hint: MessageKey }> = {
  AUTH_FAILED: { title: 'connError.AUTH_FAILED.title', hint: 'connError.AUTH_FAILED.hint' },
  HOST_NOT_FOUND: {
    title: 'connError.HOST_NOT_FOUND.title',
    hint: 'connError.HOST_NOT_FOUND.hint',
  },
  CONNECTION_REFUSED: {
    title: 'connError.CONNECTION_REFUSED.title',
    hint: 'connError.CONNECTION_REFUSED.hint',
  },
  TIMEOUT: { title: 'connError.TIMEOUT.title', hint: 'connError.TIMEOUT.hint' },
  TLS_FAILED: { title: 'connError.TLS_FAILED.title', hint: 'connError.TLS_FAILED.hint' },
  TLS_FILE_NOT_FOUND: {
    title: 'connError.TLS_FILE_NOT_FOUND.title',
    hint: 'connError.TLS_FILE_NOT_FOUND.hint',
  },
  SSH_FAILED: { title: 'connError.SSH_FAILED.title', hint: 'connError.SSH_FAILED.hint' },
  SSH_AUTH_FAILED: {
    title: 'connError.SSH_AUTH_FAILED.title',
    hint: 'connError.SSH_AUTH_FAILED.hint',
  },
  SSH_KEY_FILE_NOT_FOUND: {
    title: 'connError.SSH_KEY_FILE_NOT_FOUND.title',
    hint: 'connError.SSH_KEY_FILE_NOT_FOUND.hint',
  },
  SSH_HOST_KEY_MISMATCH: {
    title: 'connError.SSH_HOST_KEY_MISMATCH.title',
    hint: 'connError.SSH_HOST_KEY_MISMATCH.hint',
  },
  MISSING_SECRET: {
    title: 'connError.MISSING_SECRET.title',
    hint: 'connError.MISSING_SECRET.hint',
  },
  AWS_CREDENTIALS_NOT_FOUND: {
    title: 'connError.AWS_CREDENTIALS_NOT_FOUND.title',
    hint: 'connError.AWS_CREDENTIALS_NOT_FOUND.hint',
  },
  AWS_SSO_LOGIN_REQUIRED: {
    title: 'connError.AWS_SSO_LOGIN_REQUIRED.title',
    hint: 'connError.AWS_SSO_LOGIN_REQUIRED.hint',
  },
  AUTH_MECHANISM_UNAVAILABLE: {
    title: 'connError.AUTH_MECHANISM_UNAVAILABLE.title',
    hint: 'connError.AUTH_MECHANISM_UNAVAILABLE.hint',
  },
  INVALID_CONFIGURATION: {
    title: 'connError.INVALID_CONFIGURATION.title',
    hint: 'connError.INVALID_CONFIGURATION.hint',
  },
  CANCELLED: { title: 'connError.CANCELLED.title', hint: 'connError.CANCELLED.hint' },
  UNKNOWN: { title: 'connError.UNKNOWN.title', hint: 'connError.UNKNOWN.hint' },
};

export function errorMessageKeys(error: ConnectionError): { title: MessageKey; hint: MessageKey } {
  return errorMessages[error.code];
}

export const statusMessages: Record<ConnectionStatus, MessageKey> = {
  disconnected: 'status.disconnected',
  connecting: 'status.connecting',
  connected: 'status.connected',
  reconnecting: 'status.reconnecting',
  error: 'status.error',
};

export const secretLabels: Record<SecretKind, MessageKey> = {
  password: 'secret.password',
  tlsCertificateKeyFilePassword: 'secret.tlsCertificateKeyFilePassword',
  awsSessionToken: 'secret.awsSessionToken',
  sshPassword: 'secret.sshPassword',
  sshPassphrase: 'secret.sshPassphrase',
};

/** The secret a MISSING_SECRET error asks for (its detail names it). */
export function missingSecretKind(error: ConnectionError | undefined): SecretKind | undefined {
  if (error?.code !== 'MISSING_SECRET') return undefined;
  const kind = error.detail;
  return kind && Object.hasOwn(secretLabels, kind) ? (kind as SecretKind) : undefined;
}
