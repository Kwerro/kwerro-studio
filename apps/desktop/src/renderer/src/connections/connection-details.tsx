// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type ReactNode } from 'react';
import { formToUri } from '@burrowly/core';
import {
  SshHostKeyFingerprintSchema,
  type ConnectionError,
  type ConnectRequest,
  type SecretKind,
  type SecretStorageStatus,
  type StoredConnection,
} from '@burrowly/shared';
import { Button, cn, Menu } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { colorSwatches } from './colors';
import { errorMessageKeys, missingSecretKind } from './connection-text';
import { draftOf } from './editor-model';
import { useSaveConnection } from './queries';
import { SecretPrompt } from './secret-prompt';
import { StatusLabel } from './status-indicator';
import { useConnectionState, useConnectionsUi } from './store';

export function ConnectionDetails({
  connection,
  secretStorage,
}: {
  connection: StoredConnection;
  secretStorage: SecretStorageStatus;
}) {
  const { profile } = connection;
  const { id } = profile;
  const state = useConnectionState(id);
  const openEditor = useConnectionsUi((ui) => ui.openEditor);
  const askDelete = useConnectionsUi((ui) => ui.askDelete);
  const save = useSaveConnection();
  const [actionError, setActionError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await action();
    } catch (error: unknown) {
      setActionError(errorMessage(error));
    }
  };
  const connect = (secrets?: ConnectRequest['secrets']) =>
    run(() => window.burrowly.connections.connect(secrets ? { id, secrets } : { id }));
  const disconnect = () => run(() => window.burrowly.connections.disconnect({ id }));

  const provideSecret = (kind: SecretKind, value: string, remember: boolean) =>
    run(async () => {
      if (remember) {
        await save.mutateAsync({ profile: draftOf(profile), secrets: { [kind]: value } });
        await window.burrowly.connections.connect({ id });
      } else {
        await window.burrowly.connections.connect({ id, secrets: { [kind]: value } });
      }
    });

  const trustHostKey = (fingerprint: string) =>
    run(async () => {
      if (!profile.ssh) return;
      await save.mutateAsync({
        profile: { ...draftOf(profile), ssh: { ...profile.ssh, hostKeyFingerprint: fingerprint } },
        secrets: {},
      });
      await window.burrowly.connections.connect({ id });
    });

  const { status } = state;
  const busy = status === 'connecting';
  const open = status === 'connected' || status === 'reconnecting';

  return (
    <section
      className="mx-auto flex max-w-3xl flex-col gap-6 p-8"
      aria-labelledby="details-heading"
    >
      <header className="flex items-start gap-3">
        <span
          aria-hidden
          className={cn('mt-2 size-3 shrink-0 rounded-full', colorSwatches[profile.color])}
        />
        <div className="min-w-0 flex-1">
          {profile.folder && (
            <p className="text-xs text-muted">{profile.folder.replaceAll('/', ' / ')}</p>
          )}
          <h2 id="details-heading" className="truncate text-xl font-semibold">
            {profile.name}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <StatusLabel status={status} />
            {state.server && open && (
              <span className="text-sm text-muted">
                {t('details.server', {
                  version: state.server.version,
                  topology: t(`topology.${state.server.topology}`),
                })}
              </span>
            )}
            {profile.readOnly && (
              <span className="rounded border border-border px-1.5 text-xs text-muted">
                {t('details.readOnly')}
              </span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          {open || busy ? (
            <Button variant="secondary" onClick={() => void disconnect()}>
              {busy ? t('details.cancel') : t('details.disconnect')}
            </Button>
          ) : (
            <Button onClick={() => void connect()}>{t('details.connect')}</Button>
          )}
          <Button variant="secondary" onClick={() => openEditor({ kind: 'edit', id })}>
            {t('details.edit')}
          </Button>
          <Menu
            trigger={
              <Button variant="ghost" aria-label={t('details.more')}>
                ⋯
              </Button>
            }
            items={[
              {
                label: t('details.duplicate'),
                onSelect: () => openEditor({ kind: 'duplicate', id }),
              },
              { label: t('details.delete'), destructive: true, onSelect: () => askDelete(id) },
            ]}
          />
        </div>
      </header>

      {actionError && (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {t('details.actionFailed', { message: actionError })}
        </p>
      )}

      {status === 'error' && state.error && (
        <ErrorPanel error={state.error}>
          {missingSecretKind(state.error) ? (
            <SecretPrompt
              kind={missingSecretKind(state.error) as SecretKind}
              auth={profile.connection.auth}
              secretStorage={secretStorage}
              onSubmit={(value, remember) =>
                void provideSecret(missingSecretKind(state.error) as SecretKind, value, remember)
              }
            />
          ) : state.error.code === 'SSH_HOST_KEY_MISMATCH' &&
            SshHostKeyFingerprintSchema.safeParse(state.error.detail).success ? (
            <div className="flex flex-col items-start gap-2">
              <p className="font-mono text-xs break-all">
                {t('details.keyPresented', { fingerprint: state.error.detail ?? '' })}
              </p>
              <Button variant="danger" onClick={() => void trustHostKey(state.error?.detail ?? '')}>
                {t('details.trustKey')}
              </Button>
            </div>
          ) : (
            <Button variant="secondary" className="self-start" onClick={() => void connect()}>
              {t('details.retry')}
            </Button>
          )}
        </ErrorPanel>
      )}

      <Summary connection={connection} />
    </section>
  );
}

function ErrorPanel({ error, children }: { error: ConnectionError; children: ReactNode }) {
  const { title, hint } = errorMessageKeys(error);
  const showsDetail = error.detail && error.code !== 'MISSING_SECRET';
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-danger/40 bg-danger-soft p-4"
      data-testid="connection-error"
    >
      <div>
        <p className="font-semibold text-danger">{t(title)}</p>
        <p className="text-sm">{t(hint)}</p>
      </div>
      {children}
      {showsDetail && (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">{t('details.showDetails')}</summary>
          <p className="mt-1 font-mono break-all">{error.detail}</p>
        </details>
      )}
    </div>
  );
}

function Summary({ connection }: { connection: StoredConnection }) {
  const { profile } = connection;
  const { auth, tls } = profile.connection;
  const { ssh } = profile;
  const rows: [string, ReactNode][] = [
    [t('details.address'), <code className="break-all">{formToUri(profile.connection)}</code>],
    [
      t('details.auth'),
      auth.mechanism === 'none'
        ? t('details.authNone')
        : [t(`auth.mech.${auth.mechanism}`), auth.username].filter(Boolean).join(' · '),
    ],
    [t('details.tls'), t(`tls.mode.${tls.mode}`)],
    [t('details.ssh'), ssh ? `${ssh.username}@${ssh.host}:${ssh.port}` : t('details.sshNone')],
  ];
  if (ssh) {
    rows.push([
      t('details.hostKey'),
      ssh.hostKeyFingerprint ? (
        <code className="break-all">{ssh.hostKeyFingerprint}</code>
      ) : (
        t('details.hostKeyNotPinned')
      ),
    ]);
  }
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 rounded-lg border border-border bg-surface p-4 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
