// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import type { IndexBuild } from '@burrowly/core';
import { Button, ConfirmDialog } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { formatCount, formatDuration } from '../format';
import { t } from '../i18n';
import { useIndexBuilds } from './index-build-queries';
import type { CollectionTab } from './store';

/** A build's phase and how far it is, as a bar. */
export function BuildProgress({ build }: { build: IndexBuild }) {
  const { progress } = build;
  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : undefined;
  return (
    <div className="flex flex-col gap-1" data-testid="index-build-progress">
      <div className="flex flex-wrap items-baseline gap-x-3 text-xs">
        <span className="font-mono font-semibold">{build.names.join(', ')}</span>
        <span className="text-muted">{build.phase ?? t('indexes.build.starting')}</span>
        {build.runningMs !== undefined && (
          <span className="text-muted">{formatDuration(build.runningMs / 1000)}</span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={t('indexes.build.progress', { names: build.names.join(', ') })}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent !== undefined && { 'aria-valuenow': percent })}
        className="h-1.5 overflow-hidden rounded bg-hover"
      >
        <div className="h-full bg-primary" style={{ width: `${percent ?? 0}%` }} />
      </div>
      {progress && (
        <span className="text-xs text-muted tabular-nums">
          {t('indexes.build.done', {
            done: formatCount(progress.done),
            total: formatCount(progress.total),
            percent: String(percent ?? 0),
          })}
        </span>
      )}
    </div>
  );
}

/**
 * The builds running on the collection, each with Stop: one started from
 * the index dialog stops through its request; one started elsewhere by
 * killing the command that waits for it, after a confirmation.
 */
export function IndexBuildsList({ tab, readOnly }: { tab: CollectionTab; readOnly: boolean }) {
  const builds = useIndexBuilds(tab, false);
  const [stopping, setStopping] = useState<IndexBuild | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = builds.data ?? [];
  if (list.length === 0 && !error) return null;

  const stop = async (build: IndexBuild) => {
    setError(null);
    try {
      if (build.requestId) {
        await window.burrowly.edit.cancel({ requestId: build.requestId });
      } else if (build.command) {
        await window.burrowly.edit.killOp({
          connectionId: tab.connectionId,
          opid: build.command.opid,
          expected: { kind: build.command.kind, namespace: build.command.namespace ?? null },
        });
      }
    } catch (failure: unknown) {
      setError(errorMessage(failure));
    }
    void builds.refetch();
  };

  return (
    <section
      aria-label={t('indexes.build.label')}
      className="flex flex-col gap-3 rounded-md border border-border p-3"
    >
      <h3 className="text-xs font-semibold text-muted uppercase">{t('indexes.build.label')}</h3>
      {list.map((build, index) => (
        <div key={index} className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <BuildProgress build={build} />
          </div>
          {build.requestId || build.command ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={!build.requestId && readOnly}
              title={!build.requestId && readOnly ? t('edit.off.readOnly') : undefined}
              aria-label={t('indexes.build.stop', { names: build.names.join(', ') })}
              onClick={() => (build.requestId ? void stop(build) : setStopping(build))}
            >
              {t('indexes.stop')}
            </Button>
          ) : (
            <span className="text-xs text-muted">{t('indexes.build.serverFinishing')}</span>
          )}
        </div>
      ))}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {stopping && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setStopping(null);
          }}
          title={t('indexes.build.stopTitle', { names: stopping.names.join(', ') })}
          description={[
            t('indexes.build.stopWhat'),
            stopping.command && !stopping.command.mine
              ? t('server.ops.killOthers', { users: stopping.command.users.join(', ') })
              : '',
          ]
            .filter(Boolean)
            .join(' ')}
          confirmLabel={t('indexes.stop')}
          cancelLabel={t('indexes.cancel')}
          destructive
          onConfirm={() => {
            const build = stopping;
            setStopping(null);
            void stop(build);
          }}
        />
      )}
    </section>
  );
}
