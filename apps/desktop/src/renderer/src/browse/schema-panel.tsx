// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { leafText, parseCanonical } from '@burrowly/core';
import {
  schemaSampleSizes,
  type FieldStats,
  type SchemaAnalysisResponse,
  type SchemaSampleSize,
} from '@burrowly/shared';
import { Button, Checkbox, Select, cn } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';
import { cancellable, collectionQueryKey } from './document-queries';
import type { CollectionTab } from './store';

/*
 * The collection tab's Schema section: a sample of its documents (or of
 * those the query's filter matches) described path by path: how often each
 * appears and with which types, and what its values look like. Bars are
 * plain CSS, each with its number as text for screen readers.
 */

const percent = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);
const percentText = (part: number, whole: number) => `${Math.round(percent(part, whole))}%`;

/** A value as the user reads it: relaxed where it is exact, else as stored. */
function valueLabel(text: string, cut: boolean | undefined): string {
  if (cut) return `${text}…`;
  try {
    return leafText(parseCanonical(text));
  } catch {
    return text;
  }
}

function Bar({
  value,
  label,
  tone = 'primary',
}: {
  value: number;
  label: string;
  tone?: 'primary' | 'muted';
}) {
  return (
    <div className="h-2 w-full overflow-hidden rounded bg-hover" role="img" aria-label={label}>
      <div
        className={cn('h-full', tone === 'primary' ? 'bg-primary' : 'bg-muted')}
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </div>
  );
}

export function SchemaPanel({ tab }: { tab: CollectionTab }) {
  const [size, setSize] = useState<SchemaSampleSize>(1_000);
  const filterText = tab.applied.filter.trim();
  const [useFilter, setUseFilter] = useState(false);
  const [run, setRun] = useState<{ id: number; size: SchemaSampleSize; filter?: string } | null>(
    null,
  );
  const queryClient = useQueryClient();
  const key = [...collectionQueryKey(tab), 'schema-analysis', run] as const;
  const analysis = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.query.analyzeSchema({
          requestId,
          connectionId: tab.connectionId,
          database: tab.database,
          collection: tab.collection,
          size: run?.size ?? 1_000,
          ...(run?.filter && { filter: run.filter }),
        }),
      ),
    enabled: run !== null,
    staleTime: Infinity,
    retry: false,
  });

  return (
    <div className="flex flex-col gap-4 pt-3" data-testid="schema-panel">
      <p className="text-sm text-muted">{t('schema.intro')}</p>
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-sm">
          {t('schema.size')}
          <Select
            value={String(size)}
            onChange={(event) => setSize(Number(event.target.value) as SchemaSampleSize)}
            className="w-32"
          >
            {schemaSampleSizes.map((option) => (
              <option key={option} value={option}>
                {t('schema.documents', { count: formatCount(option) })}
              </option>
            ))}
          </Select>
        </label>
        {filterText && (
          <Checkbox
            label={t('schema.useFilter')}
            hint={filterText}
            checked={useFilter}
            onChange={(event) => setUseFilter(event.target.checked)}
          />
        )}
        {analysis.isFetching ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void queryClient.cancelQueries({ queryKey: key })}
          >
            {t('schema.stop')}
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={() =>
              setRun((was) => ({
                id: (was?.id ?? 0) + 1,
                size,
                ...(useFilter && filterText && { filter: filterText }),
              }))
            }
          >
            {t('schema.analyze')}
          </Button>
        )}
        {analysis.isFetching && (
          <span role="status" className="text-xs text-muted">
            {t('schema.sampling')}
          </span>
        )}
      </div>
      {analysis.error && !analysis.isFetching && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(analysis.error)}
        </p>
      )}
      {analysis.data && <SchemaResult result={analysis.data} />}
    </div>
  );
}

function SchemaResult({ result }: { result: SchemaAnalysisResponse }) {
  const notes = [
    result.duplicates > 0 && t('schema.note.duplicates', { count: formatCount(result.duplicates) }),
    result.stoppedBy === 'end' && t('schema.note.end'),
    result.stoppedBy === 'bytes' && t('schema.note.bytes'),
    result.truncated && t('schema.note.truncated'),
    result.valuesCut && t('schema.note.valuesCut'),
  ].filter((note): note is string => Boolean(note));
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" data-testid="schema-summary">
        {t('schema.summary', {
          documents: formatCount(result.sampled),
          fields: formatCount(result.fields.length),
        })}
      </p>
      {notes.map((note) => (
        <p key={note} className="text-xs text-muted">
          {note}
        </p>
      ))}
      <ul aria-label={t('schema.fields')} className="flex flex-col divide-y divide-border">
        {result.fields.map((field) => (
          <FieldRow key={field.path} field={field} sampled={result.sampled} />
        ))}
      </ul>
    </div>
  );
}

function FieldRow({ field, sampled }: { field: FieldStats; sampled: number }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="py-2" data-testid="schema-field">
      <div className="grid grid-cols-[minmax(10rem,1fr)_8rem_minmax(12rem,2fr)] items-center gap-4">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
          className="truncate text-left font-mono text-sm focus-visible:outline-2 focus-visible:outline-focus"
          title={field.path}
        >
          <span aria-hidden className="mr-1 text-muted">
            {open ? '▾' : '▸'}
          </span>
          {field.path}
        </button>
        <div className="flex flex-col gap-0.5">
          <Bar
            value={percent(field.count, sampled)}
            label={t('schema.presence', {
              percent: percentText(field.count, sampled),
              count: formatCount(field.count),
            })}
          />
          <span className="text-xs text-muted tabular-nums">
            {percentText(field.count, sampled)}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {field.types.map((type) => (
            <span
              key={type.type}
              className={cn(
                'rounded px-1.5 py-0.5 font-mono text-xs',
                field.types.length > 1 ? 'bg-warning-soft text-warning' : 'bg-hover',
              )}
            >
              {type.type} {percentText(type.count, field.count)}
            </span>
          ))}
        </div>
      </div>
      {open && <FieldDetails field={field} />}
    </li>
  );
}

function FieldDetails({ field }: { field: FieldStats }) {
  const topTotal = field.top?.reduce((sum, entry) => sum + entry.count, 0) ?? 0;
  const lengths: [string, FieldStats['strings']][] = [
    [t('schema.stringLengths'), field.strings],
    [t('schema.arrayLengths'), field.arrays],
  ];
  return (
    <div className="mt-2 grid grid-cols-1 gap-4 pl-5 md:grid-cols-2" data-testid="schema-details">
      {field.top && field.top.length > 0 && (
        <section aria-label={t('schema.topValues')} className="flex flex-col gap-1">
          <h4 className="text-xs font-semibold text-muted uppercase">
            {t('schema.topValues')}
            {field.distinct &&
              ` · ${t(field.distinct.more ? 'schema.distinctMore' : 'schema.distinct', {
                count: formatCount(field.distinct.count),
              })}`}
          </h4>
          <ol className="flex flex-col gap-1">
            {field.top.map((entry) => (
              <li
                key={entry.value}
                className="grid grid-cols-[minmax(0,1fr)_6rem_3rem] items-center gap-2 text-xs"
              >
                <span className="truncate font-mono" title={entry.value}>
                  {valueLabel(entry.value, entry.cut)}
                </span>
                <Bar
                  value={percent(entry.count, topTotal)}
                  label={t('schema.valueCount', { count: formatCount(entry.count) })}
                />
                <span className="text-right text-muted tabular-nums">
                  {formatCount(entry.count)}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
      {field.numbers && <Histogram title={t('schema.numbers')} range={field.numbers} />}
      {field.dates && <Histogram title={t('schema.dates')} range={field.dates} dates />}
      {lengths.map(
        ([title, range]) =>
          range && (
            <section key={title} aria-label={title} className="text-xs">
              <h4 className="mb-1 font-semibold text-muted uppercase">{title}</h4>
              <p className="tabular-nums">
                {t('schema.lengths', {
                  min: formatCount(range.min),
                  max: formatCount(range.max),
                  mean: formatCount(Math.round(range.mean * 10) / 10),
                })}
              </p>
            </section>
          ),
      )}
    </div>
  );
}

function Histogram({
  title,
  range,
  dates = false,
}: {
  title: string;
  range: NonNullable<FieldStats['numbers']>;
  dates?: boolean;
}) {
  const show = (value: number) =>
    dates ? new Date(value).toISOString().slice(0, 10) : formatCount(Math.round(value * 100) / 100);
  const highest = Math.max(1, ...range.histogram.map((bin) => bin.count));
  return (
    <section aria-label={title} className="flex flex-col gap-1 text-xs">
      <h4 className="font-semibold text-muted uppercase">{title}</h4>
      <p className="tabular-nums">
        {t('schema.range', { min: show(range.min), max: show(range.max), mean: show(range.mean) })}
      </p>
      <ol className="flex h-16 items-end gap-px" aria-label={t('schema.histogram')}>
        {range.histogram.map((bin, index) => (
          <li
            key={index}
            className="flex-1 bg-primary"
            style={{ height: `${Math.max(2, (bin.count / highest) * 100)}%` }}
            title={t('schema.bin', {
              from: show(bin.from),
              to: show(bin.to),
              count: formatCount(bin.count),
            })}
          >
            <span className="sr-only">
              {t('schema.bin', {
                from: show(bin.from),
                to: show(bin.to),
                count: formatCount(bin.count),
              })}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
