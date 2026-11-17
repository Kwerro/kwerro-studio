// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { schemaOfDocuments } from '@burrowly/core';
import { pageSizes } from '@burrowly/shared';
import { Button, Select } from '@burrowly/ui';
import { copyDocuments } from '../browse/copy-menu';
import { DocumentTreeView } from '../browse/document-tree-view';
import { ExportDialog } from '../browse/export-dialog';
import { NO_QUERY } from '../browse/export-fields';
import { JsonView } from '../browse/json-view';
import { useBrowseUi, type CollectionTab } from '../browse/store';
import { TableView } from '../browse/table-view';
import { JsonModeSwitch, ViewSwitch } from '../browse/view-switches';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';
import {
  runFirstPage,
  runNextPage,
  runPreviousPage,
  withRunPageSize,
  type TabPipeline,
} from './pipeline-state';
import { pipelineRunKeys, usePipelineCount, usePipelinePage } from './run-queries';

/**
 * What the last run of the whole pipeline output, a page at a time, in the
 * tab's tree, table or JSON view. Read-only: the output is not the
 * collection's documents, and the table's headers do not sort it (sort in
 * the pipeline instead).
 */
export function PipelineResults({ tab }: { tab: CollectionTab }) {
  const updateTab = useBrowseUi((ui) => ui.updateTab);
  const queryClient = useQueryClient();
  const page = usePipelinePage(tab);
  const count = usePipelineCount(tab);
  const [exporting, setExporting] = useState(false);
  const { run, pageSize } = tab.pipeline;
  if (!run) return null;
  const setPipeline = (change: (pipeline: TabPipeline) => TabPipeline) =>
    updateTab(tab.id, (current) => ({ pipeline: change(current.pipeline) }));
  const shown = page.data?.documents.length ?? 0;
  const total = count.data?.count ?? null;
  const stop = () => {
    for (const queryKey of pipelineRunKeys(tab)) void queryClient.cancelQueries({ queryKey });
  };

  let range = '…';
  if (page.data) {
    const params = {
      from: formatCount(shown === 0 ? run.skip : run.skip + 1),
      to: formatCount(run.skip + shown),
    };
    range =
      total === null
        ? t('page.range', params)
        : t('page.rangeOf', { ...params, total: formatCount(total) });
  }

  return (
    <section
      aria-label={t('aggregate.results')}
      className="flex min-h-0 flex-1 flex-col border-t border-border"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <h2 className="text-sm font-semibold">{t('aggregate.results')}</h2>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t('page.first')}
          disabled={run.skip === 0}
          onClick={() => setPipeline(runFirstPage)}
        >
          «
        </Button>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t('page.previous')}
          disabled={run.skip === 0}
          onClick={() => setPipeline(runPreviousPage)}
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
          onClick={() => setPipeline((pipeline) => runNextPage(pipeline, shown))}
        >
          ›
        </Button>
        <label className="ml-2 flex items-center gap-1.5 text-xs whitespace-nowrap text-muted">
          {t('page.size')}
          <Select
            value={pageSize}
            onChange={(event) => {
              const size = Number(event.target.value);
              setPipeline((pipeline) => withRunPageSize(pipeline, size));
            }}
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
              <Button size="sm" variant="secondary" onClick={stop}>
                {t('aggregate.stop')}
              </Button>
            </>
          )}
          {tab.view === 'json' && (
            <JsonModeSwitch
              mode={tab.jsonMode}
              onChange={(jsonMode) => updateTab(tab.id, () => ({ jsonMode }))}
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
          <ViewSwitch view={tab.view} onChange={(view) => updateTab(tab.id, () => ({ view }))} />
          <Button size="sm" variant="secondary" onClick={() => setExporting(true)}>
            {t('export.open')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setPipeline((pipeline) => ({ ...pipeline, run: null }))}
          >
            {t('aggregate.closeResults')}
          </Button>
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
      <div className="min-h-64 flex-1">
        {page.data === undefined ? (
          !page.isError && <p className="p-4 text-sm text-muted">{t('aggregate.running')}</p>
        ) : shown === 0 ? (
          <p className="p-4 text-sm text-muted">
            {t(run.skip > 0 ? 'page.noMore' : 'aggregate.noOutput')}
          </p>
        ) : tab.view === 'tree' ? (
          // A new page starts with fresh expansion state.
          <DocumentTreeView
            key={`${run.id}:${run.skip}`}
            documents={page.data.documents}
            firstNumber={run.skip + 1}
            jsonMode={tab.jsonMode}
          />
        ) : tab.view === 'table' ? (
          <TableView documents={page.data.documents} firstNumber={run.skip + 1} sort={[]} />
        ) : (
          <JsonView
            documents={page.data.documents}
            firstNumber={run.skip + 1}
            mode={tab.jsonMode}
          />
        )}
      </div>
      {exporting && (
        <ExportDialog
          source={{
            connectionId: tab.connectionId,
            database: tab.database,
            collection: tab.collection,
            query: NO_QUERY,
            sort: [],
            pipeline: { text: run.pipeline, script: '' },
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
