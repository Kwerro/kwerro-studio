// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import { compareExplains, type ExplainPlan, type TotalKey } from '@burrowly/core';
import { cn } from '@burrowly/ui';
import { formatCount } from '../format';
import { t } from '../i18n';
import { PlanGraph } from './plan-graph';

/** Labels for the totals, as the plan view shows them. */
const TOTAL_LABELS: Record<TotalKey, Parameters<typeof t>[0]> = {
  nReturned: 'explain.returned',
  totalKeysExamined: 'explain.keysExamined',
  totalDocsExamined: 'explain.docsExamined',
  executionTimeMillis: 'explain.timeMs',
};

function change(ratio: number | undefined): string {
  if (ratio === undefined) return '';
  if (ratio === 1) return t('explain.compare.same');
  return ratio < 1
    ? t('explain.compare.less', { times: (1 / ratio).toFixed(ratio < 0.1 ? 0 : 1) })
    : t('explain.compare.more', { times: ratio.toFixed(ratio > 10 ? 0 : 1) });
}

/**
 * Two explains side by side: totals with how much each changed, the marks one
 * has and the other no longer has, and both plans.
 */
export function ExplainCompare({
  before,
  after,
  beforeLabel,
  afterLabel,
}: {
  before: ExplainPlan;
  after: ExplainPlan;
  beforeLabel: string;
  afterLabel: string;
}) {
  const comparison = useMemo(() => compareExplains(before, after), [before, after]);
  const [selected, setSelected] = useState<{ before?: string; after?: string }>({});
  const rows = comparison.totals.filter(
    (row) => row.before !== undefined || row.after !== undefined,
  );
  return (
    <div
      className="min-h-0 flex-1 space-y-3 overflow-auto p-4 text-sm"
      data-testid="explain-compare"
    >
      <table className="text-xs">
        <thead>
          <tr className="text-left text-muted">
            <th className="pr-6 font-normal" />
            <th className="pr-6 font-mono font-normal">{beforeLabel}</th>
            <th className="pr-6 font-mono font-normal">{afterLabel}</th>
            <th className="font-normal">{t('explain.compare.change')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row" className="pr-6 text-left font-normal text-muted">
                {t(TOTAL_LABELS[row.key])}
              </th>
              <td className="pr-6 font-mono tabular-nums">
                {row.before !== undefined ? formatCount(row.before) : '–'}
              </td>
              <td className="pr-6 font-mono tabular-nums">
                {row.after !== undefined ? formatCount(row.after) : '–'}
              </td>
              <td
                className={cn(
                  row.key !== 'nReturned' &&
                    row.ratio !== undefined &&
                    row.ratio < 1 &&
                    'text-success',
                  row.key !== 'nReturned' &&
                    row.ratio !== undefined &&
                    row.ratio > 1 &&
                    'text-danger',
                )}
              >
                {change(row.ratio)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="space-y-1 text-xs" data-testid="explain-compare-marks">
        {comparison.gone.map((flag) => (
          <li key={`gone-${flag}`} className="text-success">
            {t('explain.compare.gone', { mark: t(`explain.flagHelp.${flag}`) })}
          </li>
        ))}
        {comparison.added.map((flag) => (
          <li key={`added-${flag}`} className="text-danger">
            {t('explain.compare.added', { mark: t(`explain.flagHelp.${flag}`) })}
          </li>
        ))}
        <li className="text-muted">
          {t(comparison.sameShape ? 'explain.compare.sameShape' : 'explain.compare.otherShape')}
        </li>
      </ul>
      <div className="grid min-h-0 grid-cols-2 gap-3">
        {(
          [
            ['before', before, beforeLabel],
            ['after', after, afterLabel],
          ] as const
        ).map(([side, plan, label]) => (
          <section
            key={side}
            aria-label={label}
            className="flex max-h-[28rem] min-h-0 flex-col rounded-md border border-border"
          >
            <h3 className="truncate border-b border-border px-3 py-1 font-mono text-xs">{label}</h3>
            {plan.root ? (
              <PlanGraph
                root={plan.root}
                label={label}
                selectedId={selected[side]}
                onSelect={(node) => setSelected((was) => ({ ...was, [side]: node.id }))}
              />
            ) : (
              <p className="p-3 text-xs text-muted">{t('explain.noPlan')}</p>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
