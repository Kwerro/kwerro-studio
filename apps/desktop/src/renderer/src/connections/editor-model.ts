// SPDX-License-Identifier: GPL-3.0-or-later

import { applicableSecretKinds, ConnectionUriError, formToUri, uriToForm } from '@burrowly/core';
import {
  ConnectionDraftSchema,
  defaultConnectionForm,
  isManagedUriOption,
  kerberosProperties,
  secretKinds,
  type AuthMechanism,
  type AwsCredentialSource,
  type ConnectionColor,
  type ConnectionDraft,
  type ConnectionForm,
  type ConnectionProfile,
  type KerberosCredential,
  type SaveConnectionRequest,
  type SecretKind,
  type SecretUpdates,
  type SshAuthMethod,
  type StoredConnection,
  type TestConnectionRequest,
  type TlsMode,
} from '@burrowly/shared';
import type { MessageKey } from '../i18n';

/*
 * The connection editor's state: what the inputs hold, as typed (ports are
 * strings until saved). Converting to a profile validates it with the same
 * schema the main process uses, and maps each problem to the field it is on.
 */

export interface HostInput {
  host: string;
  port: string;
}

/** A secret field. The saved value is never known here, only whether there is one. */
export interface SecretInput {
  saved: boolean;
  /** A new value typed by the user; empty keeps the saved one. */
  value: string;
  /** The user asked to forget the saved value. */
  clear: boolean;
}

export interface EditorState {
  id?: string;
  name: string;
  folder: string;
  color: ConnectionColor;
  readOnly: boolean;
  rememberHistory: boolean;
  editorMode: 'uri' | 'form';
  scheme: ConnectionForm['scheme'];
  hosts: HostInput[];
  defaultDatabase: string;
  replicaSet: string;
  directConnection: boolean;
  auth: {
    mechanism: AuthMechanism;
    username: string;
    authSource: string;
    /** AWS IAM: where credentials come from; the access key ID is `username`. */
    aws: { source: AwsCredentialSource; profile: string };
    /** Kerberos: an existing ticket, or the principal's password (Windows only). */
    kerberosCredential: KerberosCredential;
    /** `authMechanismProperties`; the Kerberos fields edit their keys, others are kept as loaded. */
    mechanismProperties: Record<string, string>;
  };
  tls: {
    mode: TlsMode;
    caFile: string;
    certificateKeyFile: string;
    allowInvalidCertificates: boolean;
    allowInvalidHostnames: boolean;
  };
  options: { key: string; value: string }[];
  ssh: {
    enabled: boolean;
    host: string;
    port: string;
    username: string;
    authMethod: SshAuthMethod;
    privateKeyFile: string;
    hostKeyFingerprint?: string;
  };
  secrets: Record<SecretKind, SecretInput>;
}

/** Field keys for errors: the draft path without the `connection.` prefix, e.g. `hosts.0.port`. */
export type FieldErrors = Partial<Record<string, MessageKey>>;

export type EditorTab = 'general' | 'auth' | 'tls' | 'ssh' | 'advanced';

/** Mechanisms that need a username and a password. */
export const PASSWORD_MECHANISMS: ReadonlySet<AuthMechanism> = new Set([
  'DEFAULT',
  'SCRAM-SHA-256',
  'SCRAM-SHA-1',
  'PLAIN',
]);

const DEFAULT_SSH_PORT = '22';

function emptySecrets(saved: Partial<Record<SecretKind, boolean>> = {}) {
  return Object.fromEntries(
    secretKinds.map((kind) => [kind, { saved: saved[kind] ?? false, value: '', clear: false }]),
  ) as Record<SecretKind, SecretInput>;
}

/** The connection fields of the editor, from a (valid) form. */
function fieldsFromForm(form: ConnectionForm) {
  return {
    scheme: form.scheme,
    hosts: form.hosts.map(({ host, port }) => ({
      host,
      port: port === undefined ? '' : String(port),
    })),
    defaultDatabase: form.defaultDatabase ?? '',
    replicaSet: form.replicaSet ?? '',
    directConnection: form.directConnection ?? false,
    auth: {
      mechanism: form.auth.mechanism,
      username: form.auth.username ?? '',
      authSource: form.auth.authSource ?? '',
      aws: { source: form.auth.aws?.source ?? 'default', profile: form.auth.aws?.profile ?? '' },
      kerberosCredential: form.auth.kerberos?.credential ?? 'ticket',
      mechanismProperties: { ...form.auth.mechanismProperties },
    },
    tls: {
      mode: form.tls.mode,
      caFile: form.tls.caFile ?? '',
      certificateKeyFile: form.tls.certificateKeyFile ?? '',
      allowInvalidCertificates: form.tls.allowInvalidCertificates,
      allowInvalidHostnames: form.tls.allowInvalidHostnames,
    },
    options: form.options.map((option) => ({ ...option })),
  } satisfies Partial<EditorState>;
}

export function newEditorState(): EditorState {
  return {
    name: '',
    folder: '',
    color: 'none',
    readOnly: false,
    rememberHistory: true,
    editorMode: 'form',
    ...fieldsFromForm(defaultConnectionForm()),
    ssh: {
      enabled: false,
      host: '',
      port: DEFAULT_SSH_PORT,
      username: '',
      authMethod: 'password',
      privateKeyFile: '',
    },
    secrets: emptySecrets(),
  };
}

export function editorStateFrom({ profile, savedSecrets }: StoredConnection): EditorState {
  const { ssh } = profile;
  return {
    id: profile.id,
    name: profile.name,
    folder: profile.folder,
    color: profile.color,
    readOnly: profile.readOnly,
    rememberHistory: profile.rememberHistory,
    editorMode: profile.editorMode,
    ...fieldsFromForm(profile.connection),
    ssh: ssh
      ? {
          enabled: true,
          host: ssh.host,
          port: String(ssh.port),
          username: ssh.username,
          authMethod: ssh.authMethod,
          privateKeyFile: ssh.privateKeyFile ?? '',
          ...(ssh.hostKeyFingerprint ? { hostKeyFingerprint: ssh.hostKeyFingerprint } : {}),
        }
      : { ...newEditorState().ssh },
    secrets: emptySecrets(savedSecrets),
  };
}

/** A saved profile as a save request's draft, e.g. to change one field outside the editor. */
export function draftOf(profile: ConnectionProfile): ConnectionDraft {
  const { createdAt: _created, updatedAt: _updated, ...draft } = profile;
  return draft;
}

/** A copy to edit as a new connection. Secrets are not copied: they stay with the original. */
export function duplicateState(stored: StoredConnection, name: string): EditorState {
  const { id: _id, ...rest } = editorStateFrom(stored);
  return { ...rest, name, secrets: emptySecrets() };
}

/** Sets one `authMechanismProperties` value; an empty value removes the key. */
export function setMechanismProperty(state: EditorState, key: string, value: string): EditorState {
  const mechanismProperties = { ...state.auth.mechanismProperties };
  if (value.trim() === '') delete mechanismProperties[key];
  else mechanismProperties[key] = value.trim();
  return { ...state, auth: { ...state.auth, mechanismProperties } };
}

/** Changes SSH settings; a different host or port forgets the pinned host key. */
export function updateSsh(state: EditorState, patch: Partial<EditorState['ssh']>): EditorState {
  const ssh = { ...state.ssh, ...patch };
  const moved =
    (patch.host !== undefined && patch.host.trim() !== state.ssh.host.trim()) ||
    (patch.port !== undefined && patch.port.trim() !== state.ssh.port.trim());
  if (moved) delete ssh.hostKeyFingerprint;
  return { ...state, ssh };
}

function optional(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** `''` stays unset; anything else that is not a whole number becomes NaN, which fails validation. */
function parsePort(value: string): number | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/** `a / b//c ` → `a/b/c`. */
export function normalizeFolder(folder: string): string {
  return folder
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('/');
}

function toForm(state: EditorState): ConnectionForm {
  const srv = state.scheme === 'mongodb+srv';
  const { auth, tls } = state;
  const usesCredentials = auth.mechanism !== 'none';
  const form: ConnectionForm = {
    scheme: state.scheme,
    hosts: state.hosts.map(({ host, port }) => {
      const parsed = srv ? undefined : parsePort(port);
      return parsed === undefined ? { host: host.trim() } : { host: host.trim(), port: parsed };
    }),
    auth: { mechanism: auth.mechanism },
    tls: {
      mode: tls.mode,
      allowInvalidCertificates: tls.allowInvalidCertificates,
      allowInvalidHostnames: tls.allowInvalidHostnames,
    },
    options: state.options
      .map(({ key, value }) => ({ key: key.trim(), value }))
      .filter(({ key, value }) => key !== '' || value !== ''),
  };
  const defaultDatabase = optional(state.defaultDatabase);
  if (defaultDatabase) form.defaultDatabase = defaultDatabase;
  const replicaSet = optional(state.replicaSet);
  if (replicaSet) form.replicaSet = replicaSet;
  if (state.directConnection) form.directConnection = true;
  if (usesCredentials) {
    const username = optional(auth.username);
    if (username) form.auth.username = username;
    const authSource = optional(auth.authSource);
    if (authSource) form.auth.authSource = authSource;
    // The Kerberos fields mean nothing to other mechanisms, so they are not sent with them.
    const properties = Object.entries(auth.mechanismProperties).filter(
      ([key]) =>
        auth.mechanism === 'GSSAPI' || !(kerberosProperties as readonly string[]).includes(key),
    );
    if (properties.length > 0) form.auth.mechanismProperties = Object.fromEntries(properties);
    if (auth.mechanism === 'MONGODB-AWS') {
      form.auth.aws =
        auth.aws.source === 'profile'
          ? { source: 'profile', profile: auth.aws.profile.trim() }
          : { source: auth.aws.source };
      // Only access keys use the username, as the access key ID.
      if (auth.aws.source !== 'accessKeys') delete form.auth.username;
    }
    if (auth.mechanism === 'GSSAPI') form.auth.kerberos = { credential: auth.kerberosCredential };
  }
  if (tls.mode !== 'off') {
    const caFile = optional(tls.caFile);
    if (caFile) form.tls.caFile = caFile;
    const certificateKeyFile = optional(tls.certificateKeyFile);
    if (certificateKeyFile) form.tls.certificateKeyFile = certificateKeyFile;
  }
  return form;
}

/** The profile the state describes, not yet validated. */
function toCandidate(state: EditorState): ConnectionDraft {
  const draft: ConnectionDraft = {
    name: state.name.trim(),
    folder: normalizeFolder(state.folder),
    color: state.color,
    readOnly: state.readOnly,
    rememberHistory: state.rememberHistory,
    editorMode: state.editorMode,
    connection: toForm(state),
  };
  if (state.id) draft.id = state.id;
  if (state.ssh.enabled) {
    const { ssh } = state;
    draft.ssh = {
      host: ssh.host.trim(),
      port: parsePort(ssh.port) ?? Number.NaN,
      username: ssh.username.trim(),
      authMethod: ssh.authMethod,
    };
    const keyFile = optional(ssh.privateKeyFile);
    if (ssh.authMethod === 'privateKey' && keyFile) draft.ssh.privateKeyFile = keyFile;
    if (ssh.hostKeyFingerprint) draft.ssh.hostKeyFingerprint = ssh.hostKeyFingerprint;
  }
  return draft;
}

function messageFor(field: string, state: EditorState): MessageKey {
  if (field === 'name') return 'editor.error.name';
  if (field === 'hosts') return 'editor.error.srvHosts';
  if (/^hosts\.\d+\.host$/.test(field)) return 'editor.error.host';
  if (/^hosts\.\d+\.port$/.test(field)) {
    return state.scheme === 'mongodb+srv' ? 'editor.error.srvPort' : 'editor.error.port';
  }
  if (field === 'ssh.host') return 'editor.error.host';
  if (field === 'ssh.port') return 'editor.error.port';
  if (field === 'ssh.username') return 'editor.error.required';
  if (field === 'auth.aws.profile') {
    return state.auth.aws.profile.trim() === ''
      ? 'editor.error.required'
      : 'editor.error.awsProfile';
  }
  if (field.startsWith('auth.mechanismProperties.')) return 'editor.error.mechanismProperty';
  const option = /^options\.(\d+)\.key$/.exec(field);
  if (option) {
    const key = state.options[Number(option[1])]?.key.trim() ?? '';
    return isManagedUriOption(key) ? 'editor.error.optionManaged' : 'editor.error.optionKey';
  }
  return 'editor.error.invalid';
}

export type DraftResult = { ok: true; draft: ConnectionDraft } | { ok: false; errors: FieldErrors };

/** Validates the state into a draft profile, or explains what is wrong with which field. */
export function toDraft(state: EditorState): DraftResult {
  const candidate = toCandidate(state);
  const errors: FieldErrors = {};
  const parsed = ConnectionDraftSchema.safeParse(candidate);
  if (!parsed.success) {
    // Blank option rows are dropped before validation; map indices back to the rows shown.
    const optionRows = state.options.flatMap(({ key, value }, row) =>
      key.trim() !== '' || value !== '' ? [row] : [],
    );
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String);
      const inForm = path[0] === 'connection' ? path.slice(1) : path;
      if (inForm[0] === 'options' && inForm[1] !== undefined) {
        inForm[1] = String(optionRows[Number(inForm[1])] ?? inForm[1]);
      }
      const field = inForm.join('.');
      errors[field] ??= messageFor(field, state);
    }
  }
  // Rules the schema leaves to the driver, checked here for a clearer message.
  const { auth } = candidate.connection;
  const needsUsername =
    PASSWORD_MECHANISMS.has(auth.mechanism) ||
    auth.mechanism === 'GSSAPI' ||
    (auth.mechanism === 'MONGODB-AWS' && auth.aws?.source === 'accessKeys');
  if (needsUsername && !auth.username) errors['auth.username'] ??= 'editor.error.required';
  if (candidate.ssh) {
    if (!candidate.ssh.username) errors['ssh.username'] ??= 'editor.error.required';
    if (candidate.ssh.authMethod === 'privateKey' && !candidate.ssh.privateKeyFile) {
      errors['ssh.privateKeyFile'] ??= 'editor.error.required';
    }
  }
  if (Object.keys(errors).length > 0 || !parsed.success) return { ok: false, errors };
  return { ok: true, draft: parsed.data };
}

/** Which tab holds a field, so the editor can point at the first problem. */
export function tabOf(field: string): EditorTab | undefined {
  if (/^(hosts|defaultDatabase|replicaSet|directConnection|scheme)\b/.test(field)) {
    return 'general';
  }
  if (field.startsWith('auth.')) return 'auth';
  if (field.startsWith('tls.')) return 'tls';
  if (field.startsWith('ssh.') || field === 'ssh') return 'ssh';
  if (field.startsWith('options')) return 'advanced';
  return undefined;
}

/** Secret changes for the save or test request: typed values set, forgotten ones clear. */
export function secretUpdates(state: EditorState, draft: ConnectionDraft): SecretUpdates {
  const applicable = applicableSecretKinds(draft);
  const updates: SecretUpdates = {};
  for (const kind of secretKinds) {
    if (!applicable.has(kind)) continue;
    const input = state.secrets[kind];
    if (input.value !== '') updates[kind] = input.value;
    else if (input.clear) updates[kind] = null;
  }
  return updates;
}

/** Which secret fields the editor should show for the current settings. */
export function visibleSecrets(state: EditorState): Set<SecretKind> {
  return applicableSecretKinds(toCandidate(state));
}

export function saveRequest(
  state: EditorState,
  draft: ConnectionDraft,
  { saveSecrets }: { saveSecrets: boolean },
): SaveConnectionRequest {
  return { profile: draft, secrets: saveSecrets ? secretUpdates(state, draft) : {} };
}

export function testRequest(
  state: EditorState,
  draft: ConnectionDraft,
  testId: string,
): TestConnectionRequest {
  return { testId, profile: draft, secrets: secretUpdates(state, draft) };
}

/** The connection string for the URI view, without credentials. Empty while the form is invalid. */
export function stateToUri(state: EditorState): string {
  try {
    return formToUri(toForm(state));
  } catch {
    return '';
  }
}

export type ApplyUriResult = { ok: true; state: EditorState } | { ok: false; error: MessageKey };

/**
 * Replaces the connection settings with those of a pasted URI. Credentials in
 * the URI become new secret values; without any, saved secrets are kept.
 *
 * A URI cannot say where AWS credentials come from (a profile name) or that
 * Kerberos signs in with a saved password, so with the same mechanism and no
 * credentials in the URI those settings are kept from the form.
 */
export function applyUri(state: EditorState, uri: string): ApplyUriResult {
  try {
    const { form, secrets } = uriToForm(uri.trim());
    const next: EditorState = { ...state, ...fieldsFromForm(form), secrets: { ...state.secrets } };
    if (form.auth.mechanism === state.auth.mechanism) {
      if (!form.auth.aws) next.auth.aws = { ...state.auth.aws };
      if (!form.auth.kerberos) next.auth.kerberosCredential = state.auth.kerberosCredential;
    }
    for (const [kind, value] of Object.entries(secrets) as [SecretKind, string | undefined][]) {
      if (value) next.secrets[kind] = { ...next.secrets[kind], value, clear: false };
    }
    return { ok: true, state: next };
  } catch (error: unknown) {
    const code = error instanceof ConnectionUriError ? error.code : 'INVALID_URI';
    return { ok: false, error: `uri.error.${code}` };
  }
}
