// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import {
  readExplain,
  type BsonValue,
  type ExplainPlan,
  type PlanFinding,
  type PlanNode,
} from '@burrowly/core';
import type { ExplainVerbosity } from '@burrowly/shared';
import { cn } from '@burrowly/ui';
import { DocumentTreeView } from '../browse/document-tree-view';
import { formatCount } from '../format';
import { t } from '../i18n';
import { ExplainCompare } from './explain-compare-view';
import { PlanGraph } from './plan-graph';

/** Another explain of the same tab, which this one can be compared with. */
export interface ExplainOther {
  key: string;
  label: string;
  plan: BsonValue;
}

/**
 * The explain plan viewer: the plan as a graph of stages with what each
 * returned, read and took, what is worth a look (collection scans, sorts in
 * memory, spills, hot stages, many read per document returned), the other
 * plans the server tried, and the raw output. Used by Script mode's result
 * tabs, Query and Aggregation's Explain, and the Shell.
 */
export function ExplainView({
  plan,
  verbosity,
  label = '',
  compareWith = [],
}: {
  plan: BsonValue;
  verbosity: ExplainVerbosity;
  label?: string;
  compareWith?: ExplainOther[];
}) {
  const [shown, setShown] = useState<'plan' | 'other' | 'raw'>('plan');
  const [comparedKey, setComparedKey] = useState('');
  const read = useMemo(() => readExplain(plan), [plan]);
  const compared = compareWith.find((other) => other.key === comparedKey);
  const comparedPlan = compared?.plan;
  const comparedRead = useMemo(
    () => (comparedPlan ? readExplain(comparedPlan) : undefined),
    [comparedPlan],
  );
  const others = read.candidates.length > 0 ? read.candidates.length : read.rejected.length;
  const tabs = [
    ['plan', t('explain.plan')],
    ...(others > 0 ? [['other', t('explain.otherPlans', { count: String(others) })] as const] : []),
    ['raw', t('explain.raw')],
  ] as const;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="explain-view">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-4 py-2 text-xs">
        <span className="font-semibold">{t(`explain.verbosity.${verbosity}`)}</span>
        {read.namespace && <span className="font-mono text-muted">{read.namespace}</span>}
        {read.engine && <span className="text-muted">{t(`explain.engine.${read.engine}`)}</span>}
        {read.shards.length > 0 && (
          <span className="text-muted">
            {t('explain.shards', { count: String(read.shards.length) })}
          </span>
        )}
        {compareWith.length > 0 && (
          <label className="ml-auto flex items-center gap-1 text-muted">
            {t('explain.compareWith')}
            <select
              value={compared ? comparedKey : ''}
              onChange={(event) => setComparedKey(event.target.value)}
              className="bw-select max-w-48 rounded-md border border-control-border bg-surface pl-1 py-0.5 font-mono text-text focus-visible:outline-2 focus-visible:outline-focus"
            >
              <option value="">{t('explain.compareNone')}</option>
              {compareWith.map((other) => (
                <option key={other.key} value={other.key}>
                  {other.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <div
          role="group"
          aria-label={t('explain.show')}
          className={cn(
            'flex rounded-md border border-control-border',
            compareWith.length === 0 && 'ml-auto',
          )}
        >
          {tabs.map(([option, label]) => (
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
              {label}
            </button>
          ))}
        </div>
      </div>
      {compared && comparedRead ? (
        <ExplainCompare
          before={comparedRead}
          after={read}
          beforeLabel={compared.label}
          afterLabel={label}
        />
      ) : shown === 'raw' ? (
        <div className="min-h-0 flex-1">
          <DocumentTreeView documents={[plan]} firstNumber={1} />
        </div>
      ) : shown === 'other' ? (
        <OtherPlans read={read} />
      ) : (
        <WinningPlan read={read} />
      )}
    </div>
  );
}

/** The totals of a run, on one line. */
export function Totals({ read }: { read: ExplainPlan }) {
  const { totals } = read;
  const facts: [string, number | undefined][] = [
    [t('explain.returned'), totals.nReturned],
    [t('explain.keysExamined'), totals.totalKeysExamined],
    [t('explain.docsExamined'), totals.totalDocsExamined],
    [t('explain.timeMs'), totals.executionTimeMillis],
  ];
  if (!facts.some(([, value]) => value !== undefined)) return null;
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm" data-testid="explain-totals">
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
  );
}

function findingText(finding: PlanFinding, node: PlanNode | undefined): string {
  switch (finding.kind) {
    case 'examinesMany':
      return t('explain.finding.examinesMany', {
        examined: formatCount(finding.examined ?? 0),
        returned: formatCount(finding.returned ?? 0),
      });
    case 'hot':
      return t('explain.finding.hot', {
        stage: node?.name ?? '',
        ms: formatCount(finding.selfTimeMs ?? 0),
        share: `${Math.round((finding.share ?? 0) * 100)}%`,
      });
    default:
      return t(`explain.finding.${finding.kind}`);
  }
}

function nodeById(root: PlanNode | null, id: string): PlanNode | undefined {
  if (!root) return undefined;
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = nodeById(child, id);
    if (found) return found;
  }
  return undefined;
}

function WinningPlan({ read }: { read: ExplainPlan }) {
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const selected = (selectedId && nodeById(read.root, selectedId)) || read.root || undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2 border-b border-border px-4 py-2">
        <Totals read={read} />
        {!read.hasStats && read.root && (
          <p className="text-xs text-muted">{t('explain.noStats')}</p>
        )}
        {read.truncated && <p className="text-xs text-warning">{t('explain.truncated')}</p>}
        {read.findings.length > 0 && (
          <ul role="status" aria-label={t('explain.findings')} className="space-y-1 text-xs">
            {read.findings.map((finding, index) => {
              const node = nodeById(read.root, finding.nodeId);
              return (
                <li key={index}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(finding.nodeId)}
                    className={cn(
                      'w-full rounded px-2 py-1 text-left focus-visible:outline-2 focus-visible:outline-focus',
                      finding.kind === 'hot'
                        ? 'bg-danger-soft text-danger'
                        : 'bg-warning-soft text-warning',
                    )}
                    data-testid="explain-finding"
                  >
                    {findingText(finding, node)}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {read.root ? (
        <div className="flex min-h-0 flex-1">
          <PlanGraph
            root={read.root}
            label={t('explain.winningPlan')}
            selectedId={selected?.id}
            onSelect={(node) => setSelectedId(node.id)}
          />
          {selected && <StageDetails node={selected} whole={read.totals.executionTimeMillis} />}
        </div>
      ) : (
        <p className="p-4 text-xs text-muted">{t('explain.noPlan')}</p>
      )}
    </div>
  );
}

/** Everything known about one stage. */
export function StageDetails({ node, whole }: { node: PlanNode; whole: number | undefined }) {
  const numbers: [string, string | undefined][] = [
    [t('explain.returned'), node.nReturned !== undefined ? formatCount(node.nReturned) : undefined],
    [
      t('explain.keysExamined'),
      node.keysExamined !== undefined ? formatCount(node.keysExamined) : undefined,
    ],
    [
      t('explain.docsExamined'),
      node.docsExamined !== undefined ? formatCount(node.docsExamined) : undefined,
    ],
    [t('explain.timeMs'), node.timeMs !== undefined ? formatCount(node.timeMs) : undefined],
    [
      t('explain.selfTimeMs'),
      node.selfTimeMs !== undefined
        ? whole
          ? `${formatCount(node.selfTimeMs)} (${Math.round((node.selfTimeMs / whole) * 100)}%)`
          : formatCount(node.selfTimeMs)
        : undefined,
    ],
    [t('explain.spills'), node.spills !== undefined ? formatCount(node.spills) : undefined],
    [
      t('explain.usedDisk'),
      node.usedDisk !== undefined ? t(node.usedDisk ? 'explain.yes' : 'explain.no') : undefined,
    ],
  ];
  return (
    <aside
      aria-label={t('explain.stageDetails')}
      className="w-72 shrink-0 overflow-auto border-l border-border p-3 text-xs"
      data-testid="explain-stage-details"
    >
      <h3 className="mb-2 font-mono text-sm font-semibold break-all">{node.name}</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {numbers.map(
          ([label, value]) =>
            value !== undefined && (
              <div key={label} className="contents">
                <dt className="text-muted">{label}</dt>
                <dd className="font-mono tabular-nums">{value}</dd>
              </div>
            ),
        )}
        {node.details.map((detail) => (
          <div key={detail.label} className="contents">
            <dt className="text-muted">{t(`explain.detail.${detail.label}`)}</dt>
            <dd className="font-mono break-all">{detail.value}</dd>
          </div>
        ))}
      </dl>
      {node.flags.length > 0 && (
        <ul className="mt-3 space-y-1">
          {node.flags.map((flag) => (
            <li key={flag} className="rounded bg-warning-soft px-2 py-1 text-warning">
              {t(`explain.flagHelp.${flag}`)}
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

/** The plans the server tried and set aside, with their trial numbers when it ran them. */
function OtherPlans({ read }: { read: ExplainPlan }) {
  const plans =
    read.candidates.length > 0
      ? read.candidates.map((candidate, index) => ({
          key: candidate.plan.id,
          title: candidate.winner
            ? t('explain.chosen')
            : t('explain.planNumber', { number: String(index + 1) }),
          facts: [
            candidate.score !== undefined &&
              t('explain.score', { score: candidate.score.toFixed(4) }),
            candidate.nReturned !== undefined &&
              t('explain.metric.returned', { count: formatCount(candidate.nReturned) }),
            candidate.keysExamined !== undefined &&
              t('explain.metric.keys', { count: formatCount(candidate.keysExamined) }),
            candidate.docsExamined !== undefined &&
              t('explain.metric.docs', { count: formatCount(candidate.docsExamined) }),
          ].filter(Boolean),
          root: candidate.plan,
        }))
      : read.rejected.map((root, index) => ({
          key: root.id,
          title: t('explain.planNumber', { number: String(index + 1) }),
          facts: [],
          root,
        }));
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
      <p className="text-xs text-muted">
        {t(read.candidates.length > 0 ? 'explain.triedHelp' : 'explain.rejectedHelp')}
      </p>
      {plans.map((plan) => (
        <OtherPlan key={plan.key} title={plan.title} facts={plan.facts} root={plan.root} />
      ))}
    </div>
  );
}

function OtherPlan({
  title,
  facts,
  root,
}: {
  title: string;
  facts: (string | false)[];
  root: PlanNode;
}) {
  const [selectedId, setSelectedId] = useState<string | undefined>();
  return (
    <section aria-label={title} className="rounded-md border border-border">
      <h3 className="flex flex-wrap gap-x-3 border-b border-border px-3 py-1 text-xs">
        <span className="font-semibold">{title}</span>
        <span className="text-muted">{facts.join(' · ')}</span>
      </h3>
      <div className="flex max-h-80 min-h-0">
        <PlanGraph
          root={root}
          label={title}
          selectedId={selectedId}
          onSelect={(node) => setSelectedId(node.id)}
        />
      </div>
    </section>
  );
}
