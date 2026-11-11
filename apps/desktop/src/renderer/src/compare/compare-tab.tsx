// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { linesToText, parseCanonical, toExtendedJsonText, toJsonLines } from '@burrowly/core';
import type {
  CompareEntry,
  CompareStatus,
  CompareSummary,
  FieldChangeEntry,
} from '@burrowly/shared';
import { Button, RadioGroup, cn } from '@burrowly/ui';
import type { CompareTab } from '../browse/store';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t, type MessageKey } from '../i18n';
import { useCompareUi } from './compare-store';

type Filter = 'all' | CompareStatus;

/** How many differences a "Show more" adds. */
const PAGE = 200;

const STATUS_TEXT: Record<CompareStatus, MessageKey> = {
  removed: 'compare.status.removed',
  added: 'compare.status.added',
  changed: 'compare.status.changed',
};

const CHANGE_TEXT: Record<FieldChangeEntry['change'], MessageKey> = {
  added: 'compare.change.added',
  removed: 'compare.change.removed',
  changed: 'compare.change.changed',
  type: 'compare.change.type',
  typeOnly: 'compare.change.typeOnly',
  order: 'compare.change.order',
};

/** A path as people write it: `address.city`, `tags.1`; the whole document when empty. */
const pathText = (path: string[]): string =>
  path.length === 0 ? t('compare.wholeDocument') : path.join('.');

/** An `_id` as short relaxed Extended JSON, for a list. */
function idText(canonical: string): string {
  try {
    const text = toExtendedJsonText(parseCanonical(canonical), 'relaxed');
    return text.length > 80 ? `${text.slice(0, 79)}…` : text;
  } catch {
    return canonical.slice(0, 80);
  }
}

/** A document as indented relaxed Extended JSON. */
function documentText(canonical: string): string {
  try {
    return linesToText(toJsonLines(parseCanonical(canonical), 'relaxed'));
  } catch {
    return canonical;
  }
}

function countsText(summary: CompareSummary): string {
  const { counts } = summary;
  return t('compare.counts', {
    removed: formatCount(counts.removed),
    added: formatCount(counts.added),
    changed: formatCount(counts.changed),
    same: formatCount(counts.same),
  });
}

/**
 * A compare's results: counts as it runs, the differences kept (only on
 * the left, only on the right, changed), and the two documents of the one
 * selected, read again when it is opened. Nothing here writes.
 */
export function CompareTabView({ tab }: { tab: CompareTab }) {
  const entry = useCompareUi((ui) => ui.compares[tab.compareId]);
  const summary = entry?.summary ?? null;
  const [filter, setFilter] = useState<Filter>('all');
  const [shown, setShown] = useState(PAGE);
  const [active, setActive] = useState(0);
  const running = summary?.state === 'running';

  const page = useQuery({
    queryKey: ['compare', tab.compareId, filter, shown, summary?.kept ?? 0, summary?.state],
    queryFn: async () => {
      // Pages hold at most 500; more shown means more pages.
      const pages = [];
      for (let offset = 0; offset < shown; offset += 500) {
        const next = await window.burrowly.compare.result({
          compareId: tab.compareId,
          ...(filter !== 'all' && { status: filter }),
          offset,
          limit: Math.min(500, shown - offset),
        });
        pages.push(next);
        if (offset + next.entries.length >= next.total) break;
      }
      const last = pages[pages.length - 1];
      return { total: last?.total ?? 0, entries: pages.flatMap((one) => one.entries) };
    },
    placeholderData: (previous) => previous,
  });
  const entries = page.data?.entries ?? [];
  const total = page.data?.total ?? 0;
  const selected = entries[Math.min(active, Math.max(entries.length - 1, 0))];

  return (
    <section aria-label={t('compare.label')} className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-3 pb-2">
        <h2 className="text-lg font-semibold break-all">
          {t('tabs.compareTitle', { left: tab.left, right: tab.right })}
        </h2>
      </header>
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-4 pb-3">
        <p role="status" className="text-sm" data-testid="compare-status">
          {!summary
            ? t('compare.starting')
            : summary.state === 'running'
              ? t('compare.running', {
                  left: formatCount(summary.counts.left),
                  right: formatCount(summary.counts.right),
                })
              : summary.state === 'cancelled'
                ? t('compare.cancelled', { counts: countsText(summary) })
                : summary.state === 'failed'
                  ? t('compare.failed')
                  : t('compare.done', { counts: countsText(summary) })}
        </p>
        {summary && summary.state === 'succeeded' && <ExportButton compareId={tab.compareId} />}
        {running && entry && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void window.burrowly.jobs.cancel({ jobId: entry.meta.jobId }).catch(() => undefined)
            }
          >
            {t('compare.stop')}
          </Button>
        )}
      </div>
      {summary?.error && (
        <p
          role="alert"
          className="mx-4 mt-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger"
        >
          {summary.error.message}
        </p>
      )}
      {summary && summary.state !== 'failed' && (
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pt-3 md:flex-row">
          <div className="flex min-h-0 min-w-0 flex-col gap-2 md:w-2/5">
            <RadioGroup<Filter>
              legend={t('compare.show')}
              value={filter}
              options={[
                { value: 'all', label: t('compare.filter.all') },
                { value: 'removed', label: t('compare.status.removed') },
                { value: 'added', label: t('compare.status.added') },
                { value: 'changed', label: t('compare.status.changed') },
              ]}
              onChange={(next) => {
                setFilter(next);
                setActive(0);
                setShown(PAGE);
              }}
            />
            {summary.counts.removed + summary.counts.added + summary.counts.changed >
              summary.kept && (
              <p className="text-xs text-muted">
                {t('compare.keptOnly', { kept: formatCount(summary.kept) })}
              </p>
            )}
            {page.error && (
              <p role="alert" className="text-sm text-danger">
                {errorMessage(page.error)}
              </p>
            )}
            {entries.length === 0 ? (
              <p className="text-sm text-muted">
                {running ? t('compare.noneYet') : t('compare.none')}
              </p>
            ) : (
              <DifferenceList entries={entries} active={active} onActive={setActive} />
            )}
            {total > entries.length && (
              <Button
                size="sm"
                variant="secondary"
                className="self-start"
                onClick={() => setShown(shown + PAGE)}
              >
                {t('compare.more', {
                  shown: formatCount(entries.length),
                  total: formatCount(total),
                })}
              </Button>
            )}
          </div>
          <div className="min-h-0 min-w-0 flex-1 overflow-auto pb-4">
            {selected ? (
              <DifferenceDetail key={selected.id} compareId={tab.compareId} entry={selected} />
            ) : (
              <p className="text-sm text-muted">{t('compare.pick')}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function DifferenceList({
  entries,
  active,
  onActive,
}: {
  entries: CompareEntry[];
  active: number;
  onActive: (index: number) => void;
}) {
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const index = Math.min(active, entries.length - 1);
  const optionId = (at: number) => `${listId}-option-${at}`;
  useEffect(() => {
    document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' });
  });
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const moves: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: entries.length - 1,
      PageDown: index + 10,
      PageUp: index - 10,
    };
    const to = moves[event.key];
    if (to === undefined) return;
    event.preventDefault();
    onActive(Math.min(Math.max(to, 0), entries.length - 1));
  };
  return (
    <div
      ref={listRef}
      role="listbox"
      tabIndex={0}
      aria-label={t('compare.differences')}
      aria-activedescendant={optionId(index)}
      onKeyDown={onKeyDown}
      className="min-h-0 flex-1 overflow-y-auto rounded-md border border-control-border p-1 focus-visible:outline-2 focus-visible:outline-focus"
    >
      {entries.map((entry, at) => (
        <div
          key={`${entry.status}:${entry.id}`}
          id={optionId(at)}
          role="option"
          aria-selected={at === index}
          onClick={() => onActive(at)}
          className={cn(
            'flex cursor-default flex-col rounded px-2 py-1.5',
            at === index && 'bg-hover',
          )}
        >
          <span className="flex items-baseline gap-2 text-sm">
            <span
              className={cn(
                'shrink-0 text-xs font-semibold',
                entry.status === 'removed'
                  ? 'text-danger'
                  : entry.status === 'added'
                    ? 'text-success'
                    : 'text-warning',
              )}
            >
              {t(STATUS_TEXT[entry.status])}
            </span>
            <span className="min-w-0 truncate font-mono text-xs">{idText(entry.id)}</span>
          </span>
          {entry.status === 'changed' && (
            <span className="truncate text-xs text-muted">
              {t('compare.fields', {
                fields: entry.changes.map((change) => pathText(change.path)).join(', '),
                more:
                  entry.more > 0 ? ` ${t('compare.andMore', { count: String(entry.more) })}` : '',
              })}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function DifferenceDetail({ compareId, entry }: { compareId: string; entry: CompareEntry }) {
  const documents = useQuery({
    queryKey: ['compare', compareId, 'documents', entry.id],
    queryFn: () => window.burrowly.compare.documents({ compareId, id: entry.id }),
    staleTime: 0,
  });
  const changes = documents.data?.changes ?? entry.changes;
  return (
    <div className="flex flex-col gap-3">
      <h3 className="font-mono text-sm break-all">
        {t('compare.idHeading', { id: idText(entry.id) })}
      </h3>
      {documents.data?.changedSince && (
        <p role="status" className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('compare.changedSince')}
        </p>
      )}
      {changes.length > 0 && (
        <ul aria-label={t('compare.changesList')} className="flex flex-col gap-0.5 text-sm">
          {changes.map((change) => (
            <li key={`${change.change}:${change.path.join('\u0000')}`}>
              <span className="font-mono">{pathText(change.path)}</span>
              <span className="text-muted"> — {t(CHANGE_TEXT[change.change])}</span>
            </li>
          ))}
        </ul>
      )}
      {documents.isPending && <p className="text-sm text-muted">{t('compare.reading')}</p>}
      {documents.error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(documents.error)}
        </p>
      )}
      {documents.data && (
        <div className="grid gap-3 lg:grid-cols-2">
          {(['left', 'right'] as const).map((side) => {
            const text = documents.data[side];
            return (
              <section
                key={side}
                aria-label={t(side === 'left' ? 'compare.left' : 'compare.right')}
              >
                <h4 className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">
                  {t(side === 'left' ? 'compare.left' : 'compare.right')}
                </h4>
                {text === null ? (
                  <p className="text-sm text-muted">{t('compare.absent')}</p>
                ) : (
                  <pre
                    tabIndex={0}
                    className="max-h-[60vh] overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-xs focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    {documentText(text)}
                  </pre>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** What an export of differences is doing, followed through its job. */
type ExportState =
  | { kind: 'idle' }
  | { kind: 'running'; jobId: string; read: number }
  | { kind: 'done'; written: number }
  | { kind: 'failed'; message: string };

/**
 * Runs the compare again, writing every difference with both documents to a
 * file main asks for (canonical Extended JSON). Its progress is its job's.
 */
function ExportButton({ compareId }: { compareId: string }) {
  const [state, setState] = useState<ExportState>({ kind: 'idle' });
  const jobId = state.kind === 'running' ? state.jobId : null;

  useEffect(() => {
    if (!jobId) return;
    return window.burrowly.jobs.onProgress((job) => {
      if (job.jobId !== jobId) return;
      if (job.state === 'running' || job.state === 'cancelling') {
        setState({ kind: 'running', jobId, read: job.documents });
        return;
      }
      void window.burrowly.jobs
        .result({ jobId })
        .then(({ job: ended, report }) =>
          setState(
            ended.state === 'succeeded'
              ? { kind: 'done', written: report?.written ?? 0 }
              : {
                  kind: 'failed',
                  message:
                    report?.message ??
                    t(
                      ended.state === 'cancelled'
                        ? 'compare.exportStopped'
                        : 'compare.exportFailed',
                    ),
                },
          ),
        )
        .catch((error: unknown) => setState({ kind: 'failed', message: errorMessage(error) }));
    });
  }, [jobId]);

  return (
    <>
      {state.kind === 'running' ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            void window.burrowly.jobs.cancel({ jobId: state.jobId }).catch(() => undefined)
          }
        >
          {t('compare.exportStop')}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            void window.burrowly.compare
              .export({ compareId })
              .then(({ jobId: started }) => {
                if (started) setState({ kind: 'running', jobId: started, read: 0 });
              })
              .catch((error: unknown) => setState({ kind: 'failed', message: errorMessage(error) }))
          }
        >
          {t('compare.export')}
        </Button>
      )}
      <span role="status" className="text-sm text-muted" data-testid="compare-export-status">
        {state.kind === 'running'
          ? t('compare.exporting', { read: formatCount(state.read) })
          : state.kind === 'done'
            ? t('compare.exported', { count: formatCount(state.written) })
            : ''}
      </span>
      {state.kind === 'failed' && (
        <span role="alert" className="text-sm text-danger">
          {state.message}
        </span>
      )}
    </>
  );
}
