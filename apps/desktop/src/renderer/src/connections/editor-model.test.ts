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
        auth: { mechanism: 'DEFAULT', username: '', authSource: '' },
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
