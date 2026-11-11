// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import type { SecretKind } from '@burrowly/shared';
import { Button } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { missingSecretKind } from './connection-text';
import { draftOf } from './editor-model';
import { useConnectionList, useSaveConnection } from './queries';
import { SecretPrompt } from './secret-prompt';
import { useConnectionState, useConnectionsUi } from './store';

/**
 * What a tab shows while its connection is not open: a Connect button, or,
 * when the connection needs a password that is not saved, the prompt for it
 * right there, so a session's tabs can be connected one by one without a
 * dialog. Connecting is always the user's choice.
 */
export function NotConnected({ connectionId }: { connectionId: string }) {
  const select = useConnectionsUi((ui) => ui.select);
  const state = useConnectionState(connectionId);
  const list = useConnectionList();
  const save = useSaveConnection();
  const [failed, setFailed] = useState<string | null>(null);
  const profile = list.data?.connections.find((c) => c.profile.id === connectionId)?.profile;
  const { status } = state;
  const connecting = status === 'connecting';
  const secret = status === 'error' && state.error ? missingSecretKind(state.error) : undefined;

  const run = (action: () => Promise<unknown>) => {
    setFailed(null);
    void action().catch((error: unknown) => setFailed(errorMessage(error)));
  };
  const provideSecret = (kind: SecretKind, value: string, remember: boolean) =>
    run(async () => {
      if (!profile) return;
      if (remember) {
        await save.mutateAsync({ profile: draftOf(profile), secrets: { [kind]: value } });
        await window.burrowly.connections.connect({ id: connectionId });
      } else {
        await window.burrowly.connections.connect({
          id: connectionId,
          secrets: { [kind]: value },
        });
      }
    });

  return (
    <div className="flex flex-col items-start gap-3 border-t border-border p-4 text-sm">
      <p className="text-muted">
        {t(
          connecting
            ? 'status.connecting'
            : secret
              ? 'collection.needsSecret'
              : status === 'error'
                ? 'collection.connectFailed'
                : 'collection.notConnected',
        )}
      </p>
      {secret && profile && list.data ? (
        <SecretPrompt
          kind={secret}
          auth={profile.connection.auth}
          secretStorage={list.data.secretStorage}
          onSubmit={(value, remember) => provideSecret(secret, value, remember)}
        />
      ) : (
        !connecting && (
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => run(() => window.burrowly.connections.connect({ id: connectionId }))}
            >
              {t('details.connect')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => select(connectionId)}>
              {t('collection.showConnection')}
            </Button>
          </div>
        )
      )}
      {failed && (
        <p role="alert" className="text-danger">
          {failed}
        </p>
      )}
    </div>
  );
}
