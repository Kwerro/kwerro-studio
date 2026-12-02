// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import type { UpdateInstallResponse, UpdateStatus } from '@kwerro/shared';
import { Button, Checkbox } from '@kwerro/ui';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { useChangeSettings, useSettings } from './queries';
import { useUpdateStatus } from './update-store';

function statusText(status: UpdateStatus | null): string {
  switch (status?.state) {
    case undefined:
    case 'idle':
      return '';
    case 'unsupported':
      if (status.reason === 'development') return t('updates.development');
      return status.reason === 'store' ? t('updates.store') : t('updates.notARelease');
    case 'checking':
      return t('updates.checking');
    case 'up-to-date':
      return t('updates.upToDate', { at: new Date(status.checkedAt).toLocaleString() });
    case 'available':
      return t(status.canInstall ? 'updates.available' : 'updates.availableElsewhere', {
        version: status.version,
      });
    case 'downloading':
      return t('updates.downloading', {
        version: status.version,
        percent: String(Math.round(status.percent)),
      });
    case 'ready':
      return t('updates.ready', { version: status.version });
    case 'error':
      return t(`updates.error.${status.code}`);
  }
}

/**
 * Updates, off until the user turns them on. Nothing is downloaded or
 * installed without a click; Kwerro checks each download's signature first.
 */
export function UpdateSection() {
  const settings = useSettings();
  const change = useChangeSettings();
  const status = useUpdateStatus((state) => state.status);
  const [blocked, setBlocked] = useState<
    Extract<UpdateInstallResponse, { blocked: unknown }>['blocked'] | null
  >(null);
  const [error, setError] = useState<unknown>(null);
  const unsupported = status?.state === 'unsupported';
  const busy = status?.state === 'checking' || status?.state === 'downloading';

  const act = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
    } catch (failure: unknown) {
      setError(failure);
    }
  };
  const install = (stopRunning: boolean) =>
    act(async () => {
      const result = await window.kwerro.updates.install({ stopRunning });
      setBlocked('blocked' in result ? result.blocked : null);
    });

  return (
    <>
      <Checkbox
        label={t('updates.enabled')}
        hint={t('updates.enabledHint')}
        checked={settings.updates.enabled}
        disabled={unsupported}
        onChange={(event) => change.mutate({ updates: { enabled: event.target.checked } })}
      />
      <p role="status" className="text-sm" data-testid="update-status">
        {statusText(status)}
      </p>
      {status?.state === 'downloading' && (
        <progress
          className="w-full accent-primary"
          max={100}
          value={status.percent}
          aria-label={t('updates.progress')}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={unsupported || busy}
          onClick={() => void act(() => window.kwerro.updates.check())}
        >
          {t('updates.checkNow')}
        </Button>
        {status?.state === 'available' &&
          (status.canInstall ? (
            <Button size="sm" onClick={() => void act(() => window.kwerro.updates.download())}>
              {t('updates.download', { version: status.version })}
            </Button>
          ) : (
            <a
              href={status.releaseUrl}
              target="_blank"
              rel="noreferrer"
              className="self-center text-sm text-primary underline underline-offset-2"
            >
              {t('updates.releasePage')}
            </a>
          ))}
        {status?.state === 'ready' && (
          <Button size="sm" onClick={() => void install(false)}>
            {t('updates.restart')}
          </Button>
        )}
      </div>
      {blocked && (
        <div role="alert" className="flex flex-col gap-2 rounded-md bg-warning-soft p-3 text-sm">
          <p>
            {t('updates.blocked', {
              jobs: String(blocked.jobs),
              shells: String(blocked.shells),
              streams: String(blocked.streams),
            })}
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void install(true)}>
              {t('updates.stopAndRestart')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setBlocked(null)}>
              {t('updates.wait')}
            </Button>
          </div>
        </div>
      )}
      {(error ?? change.error) && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(error ?? change.error)}
        </p>
      )}
    </>
  );
}
