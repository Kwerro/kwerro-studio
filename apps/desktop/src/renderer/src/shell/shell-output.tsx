// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import { leafText, parseCanonical, type BsonValue } from '@burrowly/core';
import type { ExplainVerbosity, ShellDisplay, ShellEvaluateResponse } from '@burrowly/shared';
import { cn } from '@burrowly/ui';
import { DocumentTreeView } from '../browse/document-tree-view';
import { JsonView } from '../browse/json-view';
import type { DocumentView } from '../browse/store';
import { TableView } from '../browse/table-view';
import { ViewSwitch } from '../browse/view-switches';
import { formatCount } from '../format';
import { t } from '../i18n';
import { ExplainView } from '../query/explain-view';
import { ValuesView } from '../query/script-result-panel';
import type { InputEntry, ShellEntry } from './output';

const TREE_ROW_HEIGHT = 26;
const JSON_LINE_HEIGHT = 20;
/** The tallest a result's view grows before it scrolls by itself. */
const MAX_VIEW_HEIGHT = 320;

/** The output of a shell tab: each input, what it printed, and how it ended. */
export function ShellOutput({ entries, removed }: { entries: ShellEntry[]; removed: number }) {
  return (
    <div role="log" aria-label={t('shell.output')} className="flex flex-col gap-3 p-3">
      {removed > 0 && (
        <p className="text-xs text-muted">{t('shell.removed', { count: formatCount(removed) })}</p>
      )}
      {entries.map((entry) =>
        entry.kind === 'restarted' ? (
          <p
            key={entry.id}
            role="status"
            className="border-t border-dashed border-border pt-2 text-xs text-muted"
          >
            {t('shell.restarted')}
          </p>
        ) : (
          <Entry key={entry.id} entry={entry} />
        ),
      )}
    </div>
  );
}

function Entry({ entry }: { entry: InputEntry }) {
  return (
    <article
      aria-label={t('shell.entry')}
      className="flex flex-col gap-1.5"
      data-testid="shell-entry"
    >
      <pre className="font-mono text-xs whitespace-pre-wrap text-muted">
        <span aria-hidden className="select-none">
          {'> '}
        </span>
        {entry.code}
      </pre>
      {entry.dropped > 0 && (
        <p className="text-xs text-warning">
          {t('shell.linesDropped', { count: formatCount(entry.dropped) })}
        </p>
      )}
      {entry.lines.length > 0 && (
        <pre
          className="max-h-96 overflow-auto font-mono text-xs whitespace-pre-wrap"
          data-testid="shell-print"
        >
          {entry.lines.join('\n')}
        </pre>
      )}
      {entry.result === undefined ? (
        <p role="status" className="text-xs text-muted">
          {t('shell.running')}
        </p>
      ) : entry.result.kind === 'failed' ? (
        <p role="alert" className="text-xs text-danger">
          {entry.result.message}
        </p>
      ) : (
        <Response response={entry.result.response} cancelled={entry.cancelled === true} />
      )}
    </article>
  );
}

function Response({
  response,
  cancelled,
}: {
  response: ShellEvaluateResponse;
  cancelled: boolean;
}) {
  const { outcome, notice } = response;
  return (
    <>
      {notice && (
        <p role="status" className="text-xs text-warning">
          {t(`shell.notice.${notice}`)}
        </p>
      )}
      {outcome.kind === 'value' ? (
        <Display display={outcome.display} />
      ) : outcome.kind === 'error' ? (
        <pre role="alert" className="font-mono text-xs whitespace-pre-wrap text-danger">
          {`${outcome.error.name}: ${outcome.error.message}`}
          {outcome.error.line !== undefined &&
            `\n${t('shell.errorAt', {
              line: String(outcome.error.line),
              column: String(outcome.error.column ?? 1),
            })}`}
        </pre>
      ) : outcome.kind === 'stopped' ? (
        <p role="status" className="text-xs text-warning">
          {cancelled ? t('shell.stopped.cancelled') : t(`shell.stopped.${outcome.reason}`)}
          {outcome.restarted && ` ${t('shell.variablesLost')}`}
        </p>
      ) : outcome.kind === 'hostEnded' ? (
        <p role="alert" className="text-xs text-danger">
          {t(`shell.ended.${outcome.reason}`)}
        </p>
      ) : null}
    </>
  );
}

function Display({ display }: { display: ShellDisplay }) {
  if (display.type === 'text') {
    return (
      <pre
        className="max-h-96 overflow-auto font-mono text-xs whitespace-pre-wrap"
        data-testid="shell-text"
      >
        {display.text}
      </pre>
    );
  }
  if (display.explain) return <Plan ejson={display.ejson} verbosity={display.explain} />;
  return (
    <Data
      ejson={display.ejson}
      shape={display.shape}
      cutShort={display.cutShort}
      more={display.more === true}
    />
  );
}

/** A plan from `explain`, in Script mode's plan view. */
function Plan({ ejson, verbosity }: { ejson: string; verbosity: ExplainVerbosity }) {
  // Main checked that it reads as one document.
  const plan = useMemo(() => parseCanonical(ejson), [ejson]);
  return (
    <div className="h-96 overflow-hidden rounded-md border border-border">
      <ExplainView plan={plan} verbosity={verbosity} />
    </div>
  );
}

function Data({
  ejson,
  shape,
  cutShort,
  more,
}: {
  ejson: string;
  shape: 'document' | 'documents' | 'value';
  cutShort: { shown: number; total: number } | undefined;
  /** A cursor's documents, with more that `it` shows. */
  more: boolean;
}) {
  // Main checked that it reads, and that it is the shape it says.
  const value = useMemo(() => parseCanonical(ejson), [ejson]);
  const moreNote = more && (
    <p className="text-xs text-muted" data-testid="shell-more">
      {t('shell.more')}
    </p>
  );
  if (shape === 'value') {
    return (
      <>
        <Value value={value} />
        {moreNote}
      </>
    );
  }
  const documents = value.type === 'array' ? value.items : [value];
  return (
    <>
      {cutShort && (
        <p role="status" className="text-xs text-warning">
          {t('shell.cutShort', {
            shown: formatCount(cutShort.shown),
            total: formatCount(cutShort.total),
          })}
        </p>
      )}
      {documents.length === 0 ? (
        <p className="font-mono text-xs text-muted">[ ]</p>
      ) : (
        <Documents documents={documents} />
      )}
      {moreNote}
    </>
  );
}

function Documents({ documents }: { documents: BsonValue[] }) {
  const [view, setView] = useState<DocumentView>('tree');
  // Each document opens one level, with a row of its own above its fields.
  const rows = documents.reduce(
    (total, document) => total + 1 + (document.type === 'document' ? document.fields.length : 0),
    0,
  );
  const height = Math.min(MAX_VIEW_HEIGHT, rows * TREE_ROW_HEIGHT + 40);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted">
          {documents.length === 1
            ? t('shell.document')
            : t('shell.documents', { count: formatCount(documents.length) })}
        </span>
        <ViewSwitch view={view} onChange={setView} />
      </div>
      <div className={cn('overflow-hidden rounded-md border border-border')} style={{ height }}>
        {view === 'tree' ? (
          <DocumentTreeView documents={documents} firstNumber={1} />
        ) : view === 'table' ? (
          <TableView documents={documents} firstNumber={1} sort={[]} />
        ) : (
          <JsonView documents={documents} firstNumber={1} mode="relaxed" />
        )}
      </div>
    </div>
  );
}

function Value({ value }: { value: BsonValue }) {
  if (value.type === 'document' || value.type === 'array') {
    const lines = value.type === 'array' ? Math.max(1, value.items.length) + 2 : 3;
    return (
      <div
        className="overflow-hidden rounded-md border border-border"
        style={{ height: Math.min(MAX_VIEW_HEIGHT, lines * JSON_LINE_HEIGHT + 4) }}
      >
        <ValuesView values={[value]} mode="relaxed" />
      </div>
    );
  }
  return (
    <p className="flex items-baseline gap-2">
      <output className="font-mono text-sm whitespace-pre-wrap" data-testid="shell-value">
        {leafText(value)}
      </output>
      <span className="text-[11px] text-muted">{t(`type.${value.type}`)}</span>
    </p>
  );
}
