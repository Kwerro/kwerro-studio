// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { defaultConnectionForm, type StoredConnection } from '@burrowly/shared';
import {
  applyUri,
  duplicateState,
  editorStateFrom,
  newEditorState,
  normalizeFolder,
  saveRequest,
  setMechanismProperty,
  stateToUri,
  tabOf,
  testRequest,
  toDraft,
  updateSsh,
  visibleSecrets,
  type EditorState,
} from './editor-model';

const ID = '11111111-1111-4111-8111-111111111111';
const FINGERPRINT = `SHA256:${'a'.repeat(43)}`;

function valid(overrides: Partial<EditorState> = {}): EditorState {
  return { ...newEditorState(), name: 'Local', ...overrides };
}

function draftOf(state: EditorState) {
  const result = toDraft(state);
  if (!result.ok) throw new Error(`invalid: ${JSON.stringify(result.errors)}`);
  return result.draft;
}

function stored(overrides: Partial<StoredConnection['profile']> = {}): StoredConnection {
  return {
    profile: {
      id: ID,
      name: 'Saved',
      folder: 'Prod',
      color: 'red',
      readOnly: true,
      rememberHistory: false,
      editorMode: 'uri',
      connection: {
        ...defaultConnectionForm(),
        auth: { mechanism: 'DEFAULT', username: 'alice', authSource: 'admin' },
      },
      ssh: {
        host: 'bastion',
        port: 2222,
        username: 'ops',
        authMethod: 'privateKey',
        privateKeyFile: '/keys/id',
        hostKeyFingerprint: FINGERPRINT,
      },
      createdAt: '2026-10-30T00:00:00.000Z',
      updatedAt: '2026-10-30T00:00:00.000Z',
      ...overrides,
    },
    savedSecrets: {
      password: true,
      tlsCertificateKeyFilePassword: false,
      awsSessionToken: false,
      sshPassword: false,
      sshPassphrase: true,
    },
  };
}

describe('toDraft', () => {
  it('builds a valid draft from a new connection', () => {
    expect(draftOf(valid())).toEqual({
      name: 'Local',
      folder: '',
      color: 'none',
      readOnly: false,
      rememberHistory: true,
      editorMode: 'form',
      connection: defaultConnectionForm(),
    });
  });

  it('trims input, normalises folders and drops blank rows', () => {
    const draft = draftOf(
      valid({
        name: '  Local  ',
        folder: ' Prod / EU// ',
        hosts: [{ host: ' db1 ', port: ' 27018 ' }],
        replicaSet: '  ',
        options: [
          { key: '', value: '' },
          { key: 'appName', value: 'x' },
        ],
      }),
    );
    expect(draft.name).toBe('Local');
    expect(draft.folder).toBe('Prod/EU');
    expect(draft.connection.hosts).toEqual([{ host: 'db1', port: 27018 }]);
    expect(draft.connection.replicaSet).toBeUndefined();
    expect(draft.connection.options).toEqual([{ key: 'appName', value: 'x' }]);
  });

  it('maps problems to the fields they are on', () => {
    const result = toDraft(
      valid({
        name: '',
        hosts: [
          { host: 'ok', port: '27017' },
          { host: '', port: 'abc' },
        ],
        auth: { ...newEditorState().auth, mechanism: 'DEFAULT' },
        options: [
          { key: '', value: '' },
          { key: 'tls', value: 'true' },
        ],
      }),
    );
    expect(result).toEqual({
      ok: false,
      errors: {
        name: 'editor.error.name',
        'hosts.1.host': 'editor.error.host',
        'hosts.1.port': 'editor.error.port',
        'auth.username': 'editor.error.required',
        // The blank first row is skipped, but the error lands on the row the user sees.
        'options.1.key': 'editor.error.optionManaged',
      },
    });
  });

  it('requires one host without a port for SRV', () => {
    const result = toDraft(
      valid({
        scheme: 'mongodb+srv',
        hosts: [
          { host: 'a.example.com', port: '' },
          { host: 'b.example.com', port: '' },
        ],
      }),
    );
    expect(result).toMatchObject({ ok: false, errors: { hosts: 'editor.error.srvHosts' } });
    // Ports typed while standard are ignored once the scheme is SRV.
    const srv = draftOf(
      valid({ scheme: 'mongodb+srv', hosts: [{ host: 'c.example.com', port: '1' }] }),
    );
    expect(srv.connection.hosts).toEqual([{ host: 'c.example.com' }]);
  });

  it('checks SSH settings only when the tunnel is on', () => {
    const off = valid();
    expect(toDraft(off).ok).toBe(true);
    const on = valid({ ssh: { ...off.ssh, enabled: true, authMethod: 'privateKey' } });
    expect(toDraft(on)).toEqual({
      ok: false,
      errors: {
        'ssh.host': 'editor.error.host',
        'ssh.username': 'editor.error.required',
        'ssh.privateKeyFile': 'editor.error.required',
      },
    });
  });
});

describe('editorStateFrom', () => {
  it('round-trips a saved profile into the same draft', () => {
    const { profile } = stored();
    const { createdAt: _c, updatedAt: _u, ...expected } = profile;
    expect(draftOf(editorStateFrom(stored()))).toEqual(expected);
  });

  it('knows which secrets are saved, but not their values', () => {
    const state = editorStateFrom(stored());
    expect(state.secrets.password).toEqual({ saved: true, value: '', clear: false });
    expect(state.secrets.sshPassphrase.saved).toBe(true);
  });

  it('duplicates without the id or secrets', () => {
    const copy = duplicateState(stored(), 'Saved (copy)');
    expect(copy.id).toBeUndefined();
    expect(copy.name).toBe('Saved (copy)');
    expect(copy.secrets.password.saved).toBe(false);
    expect(copy.ssh.hostKeyFingerprint).toBe(FINGERPRINT);
  });
});

describe('secrets in requests', () => {
  it('sends typed values, clears forgotten ones and keeps the rest', () => {
    const state = editorStateFrom(stored());
    state.secrets.password = { saved: true, value: 'new', clear: false };
    state.secrets.sshPassphrase = { saved: true, value: '', clear: true };
    const draft = draftOf(state);
    expect(saveRequest(state, draft, { saveSecrets: true }).secrets).toEqual({
      password: 'new',
      sshPassphrase: null,
    });
    expect(saveRequest(state, draft, { saveSecrets: false }).secrets).toEqual({});
    expect(testRequest(state, draft, ID)).toMatchObject({
      testId: ID,
      secrets: { password: 'new' },
    });
  });

  it('never sends a secret the settings no longer use', () => {
    const state = valid();
    state.secrets.password = { saved: false, value: 'stale', clear: false };
    expect(saveRequest(state, draftOf(state), { saveSecrets: true }).secrets).toEqual({});
    expect(visibleSecrets(state).has('password')).toBe(false);
  });
});

describe('updateSsh', () => {
  it('forgets the pinned host key when the host or port changes', () => {
    const state = editorStateFrom(stored());
    expect(updateSsh(state, { username: 'root' }).ssh.hostKeyFingerprint).toBe(FINGERPRINT);
    expect(updateSsh(state, { host: 'bastion ' }).ssh.hostKeyFingerprint).toBe(FINGERPRINT);
    expect(updateSsh(state, { host: 'other' }).ssh.hostKeyFingerprint).toBeUndefined();
    expect(updateSsh(state, { port: '22' }).ssh.hostKeyFingerprint).toBeUndefined();
  });
});

describe('URI mode', () => {
  it('shows the settings as a URI without the password', () => {
    const state = editorStateFrom(stored());
    state.secrets.password.value = 'hunter2';
    expect(stateToUri(state)).toBe('mongodb://alice@localhost:27017/?authSource=admin');
  });

  it('applies a pasted URI, moving its password into the secret field', () => {
    const result = applyUri(valid(), 'mongodb://bob:s3cret@db1:27018,db2/?replicaSet=rs0');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.hosts).toEqual([
      { host: 'db1', port: '27018' },
      { host: 'db2', port: '' },
    ]);
    expect(result.state.replicaSet).toBe('rs0');
    expect(result.state.auth.username).toBe('bob');
    expect(result.state.secrets.password.value).toBe('s3cret');
    expect(result.state.name).toBe('Local');
  });

  it('keeps a saved password when the URI has none', () => {
    const result = applyUri(editorStateFrom(stored()), 'mongodb://alice@db/');
    expect(result.ok && result.state.secrets.password).toEqual({
      saved: true,
      value: '',
      clear: false,
    });
  });

  it('explains why a URI was rejected', () => {
    expect(applyUri(valid(), 'http://nope')).toEqual({
      ok: false,
      error: 'uri.error.INVALID_SCHEME',
    });
  });
});

describe('AWS IAM and Kerberos', () => {
  const aws = (patch: Partial<EditorState['auth']>): EditorState => {
    const state = valid();
    return { ...state, auth: { ...state.auth, mechanism: 'MONGODB-AWS', ...patch } };
  };
  const kerberos = (patch: Partial<EditorState['auth']>): EditorState => {
    const state = valid();
    return {
      ...state,
      auth: { ...state.auth, mechanism: 'GSSAPI', username: 'alice@EXAMPLE.COM', ...patch },
    };
  };

  it('saves where AWS credentials come from, and a username only as an access key ID', () => {
    const profile = aws({ username: 'leftover', aws: { source: 'profile', profile: ' prod ' } });
    expect(draftOf(profile).connection.auth).toEqual({
      mechanism: 'MONGODB-AWS',
      aws: { source: 'profile', profile: 'prod' },
    });
    const keys = aws({
      username: 'AKIAIOSFODNN7EXAMPLE',
      aws: { source: 'accessKeys', profile: '' },
    });
    expect(draftOf(keys).connection.auth).toEqual({
      mechanism: 'MONGODB-AWS',
      username: 'AKIAIOSFODNN7EXAMPLE',
      aws: { source: 'accessKeys' },
    });
    expect(visibleSecrets(keys)).toEqual(new Set(['password', 'awsSessionToken']));
    expect(visibleSecrets(aws({}))).toEqual(new Set());
  });

  it('asks for the profile name or access key ID the source needs', () => {
    expect(toDraft(aws({ aws: { source: 'profile', profile: '' } }))).toEqual({
      ok: false,
      errors: { 'auth.aws.profile': 'editor.error.required' },
    });
    expect(toDraft(aws({ aws: { source: 'profile', profile: 'bad name' } }))).toEqual({
      ok: false,
      errors: { 'auth.aws.profile': 'editor.error.awsProfile' },
    });
    expect(toDraft(aws({ aws: { source: 'accessKeys', profile: '' } }))).toEqual({
      ok: false,
      errors: { 'auth.username': 'editor.error.required' },
    });
  });

  it('saves Kerberos settings and properties, and asks for the principal', () => {
    let state = kerberos({ kerberosCredential: 'password' });
    state = setMechanismProperty(state, 'SERVICE_NAME', ' mongo ');
    state = setMechanismProperty(state, 'CANONICALIZE_HOST_NAME', 'forward');
    expect(draftOf(state).connection.auth).toEqual({
      mechanism: 'GSSAPI',
      username: 'alice@EXAMPLE.COM',
      kerberos: { credential: 'password' },
      mechanismProperties: { SERVICE_NAME: 'mongo', CANONICALIZE_HOST_NAME: 'forward' },
    });
    expect(visibleSecrets(state)).toEqual(new Set(['password']));
    expect(visibleSecrets(kerberos({}))).toEqual(new Set());

    state = setMechanismProperty(state, 'SERVICE_NAME', '');
    expect(state.auth.mechanismProperties).toEqual({ CANONICALIZE_HOST_NAME: 'forward' });
    expect(toDraft(kerberos({ username: '' }))).toEqual({
      ok: false,
      errors: { 'auth.username': 'editor.error.required' },
    });
    expect(toDraft(setMechanismProperty(kerberos({}), 'SERVICE_REALM', 'A,B'))).toEqual({
      ok: false,
      errors: { 'auth.mechanismProperties.SERVICE_REALM': 'editor.error.mechanismProperty' },
    });
  });

  it('does not send Kerberos properties with another mechanism', () => {
    const state = setMechanismProperty(kerberos({}), 'SERVICE_NAME', 'mongo');
    const switched = { ...state, auth: { ...state.auth, mechanism: 'MONGODB-AWS' as const } };
    expect(draftOf(switched).connection.auth.mechanismProperties).toBeUndefined();
  });

  it('round-trips saved AWS and Kerberos settings', () => {
    for (const state of [
      aws({ aws: { source: 'profile', profile: 'prod' } }),
      setMechanismProperty(kerberos({ kerberosCredential: 'password' }), 'SERVICE_REALM', 'R'),
    ]) {
      const draft = draftOf(state);
      const reloaded = editorStateFrom(stored({ connection: draft.connection }));
      expect(draftOf(reloaded).connection).toEqual(draft.connection);
    }
  });

  it('keeps settings a URI cannot hold when the URI is applied', () => {
    const profile = aws({ aws: { source: 'profile', profile: 'prod' } });
    const viaUri = applyUri(profile, stateToUri(profile));
    expect(viaUri.ok && viaUri.state.auth.aws).toEqual({ source: 'profile', profile: 'prod' });

    const password = kerberos({ kerberosCredential: 'password' });
    const kept = applyUri(password, stateToUri(password));
    expect(kept.ok && kept.state.auth.kerberosCredential).toBe('password');

    // A URI with keys in it says so itself.
    const keys = applyUri(
      profile,
      'mongodb://AKIAIOSFODNN7EXAMPLE:secret@h/?authMechanism=MONGODB-AWS',
    );
    expect(keys.ok && keys.state.auth.aws.source).toBe('accessKeys');
    expect(keys.ok && keys.state.secrets.password.value).toBe('secret');

    // Another mechanism starts from its defaults.
    const other = applyUri(profile, 'mongodb://alice@h/?authMechanism=GSSAPI');
    expect(other.ok && other.state.auth.kerberosCredential).toBe('ticket');
  });
});

describe('helpers', () => {
  it('normalises folder paths', () => {
    expect(normalizeFolder(' a / b//c ')).toBe('a/b/c');
    expect(normalizeFolder(' / ')).toBe('');
  });

  it('knows which tab a field is on', () => {
    expect(tabOf('hosts.0.port')).toBe('general');
    expect(tabOf('auth.username')).toBe('auth');
    expect(tabOf('tls.caFile')).toBe('tls');
    expect(tabOf('ssh.host')).toBe('ssh');
    expect(tabOf('options.2.key')).toBe('advanced');
    expect(tabOf('name')).toBeUndefined();
  });
});
