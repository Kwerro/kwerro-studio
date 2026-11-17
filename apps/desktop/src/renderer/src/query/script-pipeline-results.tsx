// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { schemaOfDocuments } from '@burrowly/core';
import { pageSizes, type PipelineCountResponse } from '@burrowly/shared';
import { Button, Select } from '@burrowly/ui';
import type { DocumentPage } from '../browse/document-queries';
import { copyDocuments } from '../browse/copy-menu';
import { DocumentTreeView } from '../browse/document-tree-view';
import { ExportDialog } from '../browse/export-dialog';
import { NO_QUERY } from '../browse/export-fields';
import { JsonView } from '../browse/json-view';
import { firstPage, nextPage, previousPage, withPageSize } from '../browse/page-state';
import { useBrowseUi, type CollectionTab, type TabQuery } from '../browse/store';
import { TableView } from '../browse/table-view';
import { JsonModeSwitch, ViewSwitch } from '../browse/view-switches';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';

/**
 * What a script's `aggregate([…])` outputs, a page at a time, as Milestone
 * 6's pipeline results: read-only, in the tree, table or JSON view, with
 * header sorting off (sort in the pipeline instead) and a count that gives
 * up after a while.
 */
export function ScriptPipelineResults({
  tab,
  page,
  count,
  onStop,
}: {
  tab: CollectionTab;
  page: UseQueryResult<DocumentPage>;
  count: UseQueryResult<PipelineCountResponse>;
  onStop: () => void;
}) {
  const updateTab = useBrowseUi((ui) => ui.updateTab);
  const update = (change: (query: TabQuery) => Partial<TabQuery>) => updateTab(tab.id, change);
  const shown = page.data?.documents.length ?? 0;
  const total = count.data?.count ?? null;
  const [exporting, setExporting] = useState(false);
  const view = tab.results[tab.activeResult];

  let range = '…';
  if (page.data) {
    const params = {
      from: formatCount(shown === 0 ? tab.skip : tab.skip + 1),
      to: formatCount(tab.skip + shown),
    };
    range =
      total === null
        ? t('page.range', params)
        : t('page.rangeOf', { ...params, total: formatCount(total) });
  }

  return (
    <section aria-label={t('script.result')} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <Button
          size="sm"
          variant="secondary"
          aria-label={t('page.first')}
          disabled={tab.skip === 0}
          onClick={() => update(firstPage)}
        >
          «
        </Button>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t('page.previous')}
          disabled={tab.skip === 0}
          onClick={() => update(previousPage)}
        >
          ‹
        </Button>
        <span
          aria-live="polite"
          className="min-w-24 text-center text-sm tabular-nums"
          data-testid="pipeline-range"
        >
          {range}
        </span>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t('page.next')}
          disabled={!page.data?.hasMore || page.isPlaceholderData}
          onClick={() => update((query) => nextPage(query, shown))}
        >
          ›
        </Button>
        <label className="ml-2 flex items-center gap-1.5 text-xs whitespace-nowrap text-muted">
          {t('page.size')}
          <Select
            value={tab.pageSize}
            onChange={(event) => update(() => withPageSize(Number(event.target.value)))}
            className="h-7! w-auto py-0! text-xs"
          >
            {pageSizes.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </Select>
        </label>
        <div className="ml-auto flex items-center gap-2">
          {page.isFetching && (
            <>
              <span className="text-xs text-muted" role="status">
                {t('aggregate.running')}
              </span>
              <Button size="sm" variant="secondary" onClick={onStop}>
                {t('aggregate.stop')}
              </Button>
            </>
          )}
          {tab.view === 'json' && (
            <JsonModeSwitch
              mode={tab.jsonMode}
              onChange={(jsonMode) => update(() => ({ jsonMode }))}
            />
          )}
          {shown > 0 && page.data && (
            <Button
              size="sm"
              variant="secondary"
              title={t('copy.allHint', { count: formatCount(shown) })}
              onClick={() => void copyDocuments(page.data.documents, tab.jsonMode)}
            >
              {t('copy.all')}
            </Button>
          )}
          <ViewSwitch view={tab.view} onChange={(next) => update(() => ({ view: next }))} />
          {view && (
            <Button size="sm" variant="secondary" onClick={() => setExporting(true)}>
              {t('export.open')}
            </Button>
          )}
        </div>
      </div>
      {page.isError && (
        <div
          role="alert"
          className="flex items-center gap-3 bg-danger-soft px-4 py-2 text-sm text-danger"
        >
          {t('aggregate.runFailed', { message: errorMessage(page.error) })}
          <Button size="sm" variant="secondary" onClick={() => void page.refetch()}>
            {t('page.retry')}
          </Button>
        </div>
      )}
      {page.data?.truncatedBySize && (
        <p role="status" className="bg-warning-soft px-4 py-1.5 text-xs text-warning">
          {t('page.truncated')}
        </p>
      )}
      <div className="min-h-64 flex-1" data-results-area>
        {page.data === undefined ? (
          !page.isError && <p className="p-4 text-sm text-muted">{t('aggregate.running')}</p>
        ) : shown === 0 ? (
          <p className="p-4 text-sm text-muted">
            {t(tab.skip > 0 ? 'page.noMore' : 'aggregate.noOutput')}
          </p>
        ) : tab.view === 'tree' ? (
          // A new page starts with fresh expansion state.
          <DocumentTreeView
            key={`${tab.runId}:${tab.activeResult}:${tab.skip}`}
            documents={page.data.documents}
            firstNumber={tab.skip + 1}
          />
        ) : tab.view === 'table' ? (
          <TableView documents={page.data.documents} firstNumber={tab.skip + 1} sort={[]} />
        ) : (
          <JsonView
            documents={page.data.documents}
            firstNumber={tab.skip + 1}
            mode={tab.jsonMode}
          />
        )}
      </div>
      {exporting && view && (
        <ExportDialog
          source={{
            connectionId: tab.connectionId,
            database: tab.database,
            collection: view.collection,
            query: NO_QUERY,
            sort: [],
            // Main reads the pipeline, options and scope from the statement, as for a run.
            pipeline: { text: '[]', script: view.text },
          }}
          filtered
          jsonMode={tab.jsonMode}
          shownFields={() => schemaOfDocuments(page.data?.documents ?? [])}
          onClose={() => setExporting(false)}
        />
      )}
    </section>
  );
}
