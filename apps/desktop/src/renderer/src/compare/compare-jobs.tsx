// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from 'react';
import { Button } from '@burrowly/ui';
import { formatCount } from '../format';
import { t } from '../i18n';
import { followCompares, showCompare, useCompareUi, type CompareEntryState } from './compare-store';

function label({ meta, summary }: CompareEntryState): string {
  const names = { left: meta.left, right: meta.right };
  if (!summary || summary.state === 'running') {
    return t('compare.job.running', {
      ...names,
      read: formatCount((summary?.counts.left ?? 0) + (summary?.counts.right ?? 0)),
    });
  }
  return t(summary.state === 'succeeded' ? 'compare.job.done' : 'compare.job.ended', names);
}

/**
 * The compares running in this window, in the sidebar with the other jobs:
 * a click shows its tab again. Their end is announced, also when the tab is
 * closed; a finished compare stays in its tab.
 */
export function CompareJobs() {
  useEffect(followCompares, []);
  const compares = Object.values(useCompareUi((ui) => ui.compares));
  // Running compares are listed; a finished one lives in its tab, and its end is announced.
  const running = compares.filter(({ summary }) => !summary || summary.state === 'running');
  if (compares.length === 0) return null;
  return (
    <>
      <div role="status" className="sr-only">
        {compares
          .filter(({ summary }) => summary && summary.state !== 'running')
          .map((entry) => (
            <p key={entry.meta.compareId}>{label(entry)}</p>
          ))}
      </div>
      {running.length > 0 && (
        <ul
          aria-label={t('compare.jobs')}
          className="flex flex-col gap-1 border-t border-border p-2"
        >
          {running.map((entry) => (
            <li key={entry.meta.compareId}>
              <Button
                size="sm"
                variant="secondary"
                className="w-full justify-start truncate"
                onClick={() => showCompare(entry.meta)}
              >
                {label(entry)}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
