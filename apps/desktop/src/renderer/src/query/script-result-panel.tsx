// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  leafText,
  toJsonLines,
  type BsonValue,
  type EJsonMode,
  type JsonLine,
} from '@burrowly/core';
import { Button, cn } from '@burrowly/ui';
import { DocumentTreeView } from '../browse/document-tree-view';
import { JsonView } from '../browse/json-view';
import { tokenClasses } from '../browse/json-tokens';
import { useBrowseUi, type CollectionTab } from '../browse/store';
import { TableView } from '../browse/table-view';
import { JsonModeSwitch, ViewSwitch } from '../browse/view-switches';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';
import { ExplainView, type ExplainOther } from './explain-view';
import type { ScriptResult } from './script-results';

const LINE_HEIGHT = 20;
const INDENT_PX = 16;

/**
 * What a statement other than a plain find returned, in the view that fits
 * it: one value, one document, documents, or a list of values. Read-only.
 */
export function ScriptResultPanel({
  tab,
  result,
  isFetching,
  error,
  onRetry,
  onStop,
  label = '',
  explains = [],
}: {
  tab: CollectionTab;
  result: ScriptResult | undefined;
  /** The result tab's label, and the tab's other explains, which a plan may be compared with. */
  label?: string;
  explains?: ExplainOther[];
  isFetching: boolean;
  error: unknown;
  onRetry: () => void;
  onStop: () => void;
}) {
  const updateTab = useBrowseUi((ui) => ui.updateTab);
  const showsDocuments =
    result?.kind === 'documents' || (result?.kind === 'document' && result.document !== null);
  const showsJson = result?.kind === 'values' || (showsDocuments && tab.view === 'json');

  return (
    <section aria-label={t('script.result')} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <span className="text-xs text-muted" data-testid="script-result-summary">
          {result ? summary(result) : ''}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {isFetching && (
            <>
              <span className="text-xs text-muted" role="status">
                {t('script.running')}
              </span>
              <Button size="sm" variant="secondary" onClick={onStop}>
                {t('aggregate.stop')}
              </Button>
            </>
          )}
          {showsJson && (
            <JsonModeSwitch
              mode={tab.jsonMode}
              onChange={(jsonMode) => updateTab(tab.id, () => ({ jsonMode }))}
            />
          )}
          {showsDocuments && (
            <ViewSwitch view={tab.view} onChange={(view) => updateTab(tab.id, () => ({ view }))} />
          )}
        </div>
      </div>
      {error !== null && error !== undefined && !isFetching && (
        <div
          role="alert"
          className="flex items-center gap-3 bg-danger-soft px-4 py-2 text-sm text-danger"
        >
          {t('script.failed', { message: errorMessage(error) })}
          <Button size="sm" variant="secondary" onClick={onRetry}>
            {t('page.retry')}
          </Button>
        </div>
      )}
      {result?.notices.map((notice) => (
        <p key={notice} role="status" className="bg-warning-soft px-4 py-1.5 text-xs text-warning">
          {t(`script.notice.${notice}`)}
        </p>
      ))}
      {(result?.kind === 'documents' || result?.kind === 'values') && result.truncated && (
        <p role="status" className="bg-warning-soft px-4 py-1.5 text-xs text-warning">
          {t('script.truncated')}
        </p>
      )}
      <div className="min-h-64 flex-1" data-results-area>
        {result === undefined ? (
          isFetching && <p className="p-4 text-sm text-muted">{t('script.running')}</p>
        ) : (
          <ResultBody tab={tab} result={result} label={label} explains={explains} />
        )}
      </div>
    </section>
  );
}

function summary(result: ScriptResult): string {
  switch (result.kind) {
    case 'value':
      return t('script.summary.value');
    case 'document':
      return t(result.document ? 'script.summary.document' : 'script.summary.noDocument');
    case 'documents':
      return t('script.summary.documents', { count: formatCount(result.documents.length) });
    case 'values':
      return t('script.summary.values', { count: formatCount(result.values.length) });
    case 'explain':
      return t('script.summary.explain');
  }
}

function ResultBody({
  tab,
  result,
  label,
  explains,
}: {
  tab: CollectionTab;
  result: ScriptResult;
  label: string;
  explains: ExplainOther[];
}) {
  switch (result.kind) {
    case 'value':
      return <ValueView value={result.value} mode={tab.jsonMode} />;
    case 'document':
      return result.document === null ? (
        <p className="p-4 text-sm text-muted">{t('script.noDocument')}</p>
      ) : (
        <DocumentsView tab={tab} documents={[result.document]} />
      );
    case 'documents':
      return result.documents.length === 0 ? (
        <p className="p-4 text-sm text-muted">{t('script.noDocuments')}</p>
      ) : (
        <DocumentsView tab={tab} documents={result.documents} />
      );
    case 'values':
      return result.values.length === 0 ? (
        <p className="p-4 text-sm text-muted">{t('script.noValues')}</p>
      ) : (
        <ValuesView values={result.values} mode={tab.jsonMode} />
      );
    case 'explain':
      return (
        <ExplainView
          plan={result.plan}
          verbosity={result.verbosity}
          label={label}
          compareWith={explains}
        />
      );
  }
}

function DocumentsView({ tab, documents }: { tab: CollectionTab; documents: BsonValue[] }) {
  switch (tab.view) {
    case 'tree':
      return <DocumentTreeView documents={documents} firstNumber={1} />;
    case 'table':
      return <TableView documents={documents} firstNumber={1} sort={[]} />;
    case 'json':
      return <JsonView documents={documents} firstNumber={1} mode={tab.jsonMode} />;
  }
}

/** One value, such as a count, large, with its BSON type. */
function ValueView({ value, mode }: { value: BsonValue; mode: EJsonMode }) {
  if (value.type === 'document' || value.type === 'array') {
    return <ValuesView values={[value]} mode={mode} />;
  }
  return (
    <div className="flex flex-col items-start gap-1 p-6">
      <output className="font-mono text-3xl tabular-nums" data-testid="script-value">
        {leafText(value)}
      </output>
      <span className="text-xs text-muted">{t(`type.${value.type}`)}</span>
    </div>
  );
}

type Row = { number?: number; line: JsonLine };

/**
 * A numbered list of values as Extended JSON, one line per scalar and
 * pretty-printed documents and arrays. Virtualized by line.
 */
export function ValuesView({ values, mode }: { values: BsonValue[]; mode: EJsonMode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(
    () =>
      values.flatMap((value, index): Row[] =>
        toJsonLines(value, mode).map((line, lineIndex) =>
          lineIndex === 0 ? { number: index + 1, line } : { line },
        ),
      ),
    [values, mode],
  );
  // The virtualizer hands out fresh functions on every render by design; the compiler skips this hook.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 30,
  });

  return (
    <div
      ref={scrollRef}
      role="region"
      aria-label={t('script.values')}
      // Scrollable with the keyboard.
      tabIndex={0}
      className="h-full overflow-auto bg-surface font-mono text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
      data-testid="values-view"
    >
      <div className="relative min-w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          return (
            <div
              key={item.key}
              className="absolute top-0 left-0 flex w-max min-w-full items-center whitespace-pre"
              style={{ height: LINE_HEIGHT, transform: `translateY(${item.start}px)` }}
            >
              <span
                className={cn(
                  'w-14 shrink-0 pr-3 text-right font-sans text-[11px] text-muted tabular-nums',
                )}
              >
                {row.number?.toLocaleString('en') ?? ''}
              </span>
              <span style={{ paddingLeft: row.line.depth * INDENT_PX }}>
                {row.line.tokens.map((token, index) => (
                  <span key={index} className={tokenClasses[token.kind]}>
                    {token.text}
                  </span>
                ))}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
