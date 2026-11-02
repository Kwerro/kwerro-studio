// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import { explainSummary, type BsonValue, type PlanStage } from '@burrowly/core';
import type { ExplainVerbosity } from '@burrowly/shared';
import { cn } from '@burrowly/ui';
import { DocumentTreeView } from '../browse/document-tree-view';
import { formatCount } from '../format';
import { t } from '../i18n';

/**
 * A minimal, read-only explain plan viewer: the winning plan as a tree of
 * stages with what each read and returned, the totals, a pipeline's later
 * stages and the rejected plans, with the raw output a click away.
 * Milestone 9's explain viewer replaces it.
 */
export function ExplainView({ plan, verbosity }: { plan: BsonValue; verbosity: ExplainVerbosity }) {
  const [shown, setShown] = useState<'plan' | 'raw'>('plan');
  const summary = useMemo(() => explainSummary(plan), [plan]);
  const { totals } = summary;
  const facts: [string, number | undefined][] = [
    [t('explain.returned'), totals.nReturned],
    [t('explain.keysExamined'), totals.totalKeysExamined],
    [t('explain.docsExamined'), totals.totalDocsExamined],
    [t('explain.timeMs'), totals.executionTimeMillis],
  ];

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="explain-view">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-4 py-2 text-xs">
        <span className="font-semibold">{t(`explain.verbosity.${verbosity}`)}</span>
        {summary.namespace && <span className="font-mono text-muted">{summary.namespace}</span>}
        {summary.engine === 'sbe' && <span className="text-muted">{t('explain.sbe')}</span>}
        <div
          role="group"
          aria-label={t('explain.show')}
          className="ml-auto flex rounded-md border border-border"
        >
          {(['plan', 'raw'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={shown === option}
              onClick={() => setShown(option)}
              className={cn(
                'px-2 py-0.5 first:rounded-l-md last:rounded-r-md focus-visible:outline-2 focus-visible:outline-focus',
                shown === option ? 'bg-hover font-semibold' : 'text-muted hover:text-text',
              )}
            >
              {t(`explain.${option}`)}
            </button>
          ))}
        </div>
      </div>
      {shown === 'raw' ? (
        <div className="min-h-0 flex-1">
          <DocumentTreeView documents={[plan]} firstNumber={1} />
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4 text-sm">
          {facts.some(([, value]) => value !== undefined) && (
            <dl className="flex flex-wrap gap-x-6 gap-y-1" data-testid="explain-totals">
              {facts.map(
                ([label, value]) =>
                  value !== undefined && (
                    <div key={label} className="flex gap-1.5">
                      <dt className="text-muted">{label}</dt>
                      <dd className="font-mono tabular-nums">{formatCount(value)}</dd>
                    </div>
                  ),
              )}
            </dl>
          )}
          {summary.collectionScan && (
            <p role="status" className="rounded bg-warning-soft px-3 py-1.5 text-xs text-warning">
              {t('explain.collectionScan')}
            </p>
          )}
          <section aria-label={t('explain.winningPlan')}>
            <h3 className="mb-1 text-xs font-semibold text-muted uppercase">
              {t('explain.winningPlan')}
            </h3>
            {summary.winningPlan ? (
              <StageList stages={[summary.winningPlan]} />
            ) : (
              <p className="text-xs text-muted">{t('explain.noPlan')}</p>
            )}
          </section>
          {summary.pipeline.length > 0 && (
            <section aria-label={t('explain.pipeline')}>
              <h3 className="mb-1 text-xs font-semibold text-muted uppercase">
                {t('explain.pipeline')}
              </h3>
              <ol className="space-y-0.5 font-mono text-xs">
                {summary.pipeline.map((stage, index) => (
                  <li key={index} className="flex gap-3">
                    <span className="font-semibold">{stage.stage}</span>
                    <Metrics nReturned={stage.nReturned} ms={stage.executionTimeMillisEstimate} />
                  </li>
                ))}
              </ol>
            </section>
          )}
          {summary.rejectedPlans.length > 0 && (
            <details>
              <summary className="cursor-pointer text-xs font-semibold text-muted uppercase">
                {t('explain.rejectedPlans', { count: String(summary.rejectedPlans.length) })}
              </summary>
              <div className="mt-1 space-y-2">
                {summary.rejectedPlans.map((rejected, index) => (
                  <StageList key={index} stages={[rejected]} />
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/** Stages as a nested list, the stage that runs last at the top. */
function StageList({ stages }: { stages: PlanStage[] }) {
  return (
    <ul className="space-y-0.5 border-l border-border pl-3 font-mono text-xs first:border-l-0 first:pl-0">
      {stages.map((stage, index) => (
        <li key={index}>
          <div className="flex flex-wrap items-baseline gap-x-3">
            <span
              className={cn('font-semibold', stage.stage === 'COLLSCAN' && 'text-warning')}
              data-testid="plan-stage"
            >
              {stage.stage}
            </span>
            {stage.details.map((detail) => (
              <span key={detail.label} className="text-muted">
                {detail.label} <span className="text-text">{detail.value}</span>
              </span>
            ))}
            <Metrics
              nReturned={stage.nReturned}
              keys={stage.keysExamined}
              docs={stage.docsExamined}
              ms={stage.executionTimeMillisEstimate}
            />
          </div>
          {stage.children.length > 0 && <StageList stages={stage.children} />}
        </li>
      ))}
    </ul>
  );
}

function Metrics({
  nReturned,
  keys,
  docs,
  ms,
}: {
  nReturned?: number | undefined;
  keys?: number | undefined;
  docs?: number | undefined;
  ms?: number | undefined;
}) {
  const parts = [
    nReturned !== undefined && t('explain.metric.returned', { count: formatCount(nReturned) }),
    keys !== undefined && t('explain.metric.keys', { count: formatCount(keys) }),
    docs !== undefined && t('explain.metric.docs', { count: formatCount(docs) }),
    ms !== undefined && t('explain.metric.ms', { count: formatCount(ms) }),
  ].filter(Boolean);
  return parts.length > 0 ? (
    <span className="font-sans text-muted">{parts.join(' · ')}</span>
  ) : null;
}
