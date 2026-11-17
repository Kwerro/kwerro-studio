// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo } from 'react';
import { Button } from '@burrowly/ui';
import { DocumentTreeView } from '../browse/document-tree-view';
import { JsonView } from '../browse/json-view';
import { useBrowseUi, type CollectionTab } from '../browse/store';
import { TableView } from '../browse/table-view';
import { JsonModeSwitch, ViewSwitch } from '../browse/view-switches';
import { formatCount } from '../format';
import { t } from '../i18n';
import { clearWatch, restartWatch, stopWatch, useWatchStreams } from './watch-streams';

/**
 * A change stream as a live list, newest event first, in the tab's tree,
 * table or JSON view. Stop closes it on the server and keeps the events;
 * Restart opens it again. It also stops when its result or tab closes.
 */
export function WatchPanel({ tab, streamKey }: { tab: CollectionTab; streamKey: string }) {
  const stream = useWatchStreams((state) => state.streams[streamKey]);
  const updateTab = useBrowseUi((ui) => ui.updateTab);
  const events = stream?.events;
  // Newest first, parsed once per change of the list.
  const documents = useMemo(
    () => [...(events ?? [])].reverse().map((event) => event.value),
    [events],
  );
  const shortened = events?.some((event) => event.shortened) ?? false;
  if (!stream) return null;
  const live = stream.status === 'live';

  let status: string;
  if (stream.status === 'opening') status = t('watch.opening');
  else if (live) status = t('watch.live');
  else if (stream.status === 'failed') status = t('watch.failed', { message: stream.error ?? '' });
  else
    status = t(`watch.ended.${stream.ended?.reason ?? 'stopped'}`, {
      message: stream.ended?.message ?? '',
    });

  return (
    <section aria-label={t('watch.result')} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-4 py-2 text-xs">
        <span
          role="status"
          data-testid="watch-status"
          className={
            live
              ? 'font-semibold text-success'
              : stream.status === 'failed'
                ? 'text-danger'
                : 'text-muted'
          }
        >
          {live && <span aria-hidden="true">● </span>}
          {status}
        </span>
        <span className="tabular-nums text-muted" data-testid="watch-count">
          {t('watch.events', { count: formatCount(stream.events.length) })}
        </span>
        {stream.dropped > 0 && (
          <span className="text-warning">
            {t('watch.dropped', { count: formatCount(stream.dropped) })}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {live ? (
            <Button size="sm" variant="secondary" onClick={() => stopWatch(streamKey)}>
              {t('watch.stop')}
            </Button>
          ) : (
            stream.status !== 'opening' && (
              <Button size="sm" variant="secondary" onClick={() => restartWatch(streamKey)}>
                {t('watch.restart')}
              </Button>
            )
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={stream.events.length === 0}
            onClick={() => clearWatch(streamKey)}
          >
            {t('watch.clear')}
          </Button>
          {tab.view === 'json' && (
            <JsonModeSwitch
              mode={tab.jsonMode}
              onChange={(jsonMode) => updateTab(tab.id, () => ({ jsonMode }))}
            />
          )}
          <ViewSwitch view={tab.view} onChange={(view) => updateTab(tab.id, () => ({ view }))} />
        </div>
      </div>
      {shortened && (
        <p role="status" className="bg-warning-soft px-4 py-1.5 text-xs text-warning">
          {t('watch.shortened')}
        </p>
      )}
      <div className="min-h-64 flex-1" data-results-area>
        {documents.length === 0 ? (
          live && <p className="p-4 text-sm text-muted">{t('watch.waiting')}</p>
        ) : tab.view === 'tree' ? (
          <DocumentTreeView documents={documents} firstNumber={1} />
        ) : tab.view === 'table' ? (
          <TableView documents={documents} firstNumber={1} sort={[]} />
        ) : (
          <JsonView documents={documents} firstNumber={1} mode={tab.jsonMode} />
        )}
      </div>
    </section>
  );
}
