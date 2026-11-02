// SPDX-License-Identifier: GPL-3.0-or-later

import { inlineLiteralText, parseCanonical } from '@burrowly/core';
import { scriptWriteCounts, type ScriptWriteRunResponse } from '@burrowly/shared';
import { formatCount } from '../format';
import { t } from '../i18n';

/**
 * What a confirmed write did: how many documents it inserted, matched,
 * changed, deleted or upserted, and the ids it inserted. Kept as main
 * returned it; showing it never runs the write again.
 */
export function WriteSummaryPanel({ written }: { written: ScriptWriteRunResponse }) {
  const { operation, target, counts, ids, moreIds, returned, indexes } = written;
  const returnedLabel =
    operation === 'findOneAndDelete'
      ? t('script.written.deletedDocument')
      : t(returned?.when === 'after' ? 'script.written.after' : 'script.written.before');
  const where = target.collection ?? target.database;
  return (
    <section
      aria-label={t('script.written.label')}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 text-sm"
      data-testid="write-summary"
    >
      <p className="font-medium text-success" role="status">
        {t('script.written.done', { operation, target: where })}
      </p>
      <dl className="grid w-fit grid-cols-[auto_auto] gap-x-6 gap-y-1">
        {scriptWriteCounts.map((name) => {
          const count = counts[name];
          if (count === undefined) return null;
          return (
            <div key={name} className="contents">
              <dt className="text-muted">{t(`script.written.${name}`)}</dt>
              <dd className="tabular-nums" data-testid={`written-${name}`}>
                {formatCount(count)}
              </dd>
            </div>
          );
        })}
      </dl>
      {indexes && indexes.length > 0 && (
        <ul className="flex flex-col gap-0.5" data-testid="written-indexes">
          {indexes.map(({ name, change }) => (
            <li key={`${change}-${name}`}>{t(`script.written.index.${change}`, { name })}</li>
          ))}
        </ul>
      )}
      {returned && (
        <div className="flex flex-col gap-1" data-testid="written-document">
          {returned.document === null ? (
            <span className="text-muted">{t('script.written.none')}</span>
          ) : (
            <>
              <span className="text-xs text-muted">{returnedLabel}</span>
              <pre className="overflow-auto rounded border border-border bg-sidebar p-2 font-mono text-xs whitespace-pre-wrap">
                {inlineLiteralText(parseCanonical(returned.document))}
              </pre>
            </>
          )}
        </div>
      )}
      {ids.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted">{t('script.written.ids')}</span>
          <ul className="flex flex-col gap-0.5 rounded border border-border bg-sidebar p-2 font-mono text-xs">
            {ids.map((id, i) => (
              <li key={i} className="truncate">
                {inlineLiteralText(parseCanonical(id))}
              </li>
            ))}
          </ul>
          {moreIds && (
            <span className="text-xs text-muted">
              {t('script.written.moreIds', { count: formatCount(ids.length) })}
            </span>
          )}
        </div>
      )}
      <p className="text-xs text-muted">{t('script.written.noUndo')}</p>
    </section>
  );
}
