// SPDX-License-Identifier: GPL-3.0-or-later

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CrashEntry, CrashProcess } from '@burrowly/shared';
import { Button, Checkbox } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t, type MessageKey } from '../i18n';
import { useChangeSettings, useSettings } from './queries';

const crashesKey = ['crashes'] as const;

/** Where a crash can be reported: a new issue, which the user reads and edits before sending. */
const NEW_ISSUE_URL = 'https://github.com/Burrowly-DB/burrowly/issues/new';

const PROCESS_NAMES: Record<CrashProcess, MessageKey> = {
  main: 'crashes.process.main',
  renderer: 'crashes.process.renderer',
  'shell-host': 'crashes.process.shellHost',
  'data-host': 'crashes.process.dataHost',
  gpu: 'crashes.process.gpu',
  utility: 'crashes.process.utility',
  other: 'crashes.process.other',
};

/** What an entry holds, as shown and as a report would carry it. */
const entryText = ({ id: _id, ...entry }: CrashEntry) => JSON.stringify(entry, null, 2);

function reportUrl(entry: CrashEntry): string {
  const params = new URLSearchParams({
    title: t('crashes.reportTitle', {
      process: t(PROCESS_NAMES[entry.process]),
      reason: entry.reason,
    }),
    body: `${t('crashes.reportBody')}\n\n\`\`\`json\n${entryText(entry)}\n\`\`\`\n\n${t('crashes.reportDoing')}\n`,
  });
  return `${NEW_ISSUE_URL}?${params.toString()}`;
}

/**
 * The crashes kept on this machine, and the switch to keep them. Nothing is
 * sent by the app: "Report on GitHub" opens a filled-in issue in the browser,
 * which the user reads and sends themselves.
 */
export function CrashSection() {
  const settings = useSettings();
  const change = useChangeSettings();
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: crashesKey,
    queryFn: () => window.burrowly.crashes.list(),
  });
  const remove = useMutation({
    mutationFn: (request: { id: string } | { all: true }) =>
      window.burrowly.crashes.delete(request),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: crashesKey }),
  });
  const crashes = list.data?.crashes ?? [];

  return (
    <>
      <Checkbox
        label={t('crashes.keep')}
        hint={t('crashes.keepHint')}
        checked={settings.crashes.keep}
        onChange={(event) => change.mutate({ crashes: { keep: event.target.checked } })}
      />
      {crashes.length === 0 ? (
        <p className="text-sm text-muted">{t('crashes.none')}</p>
      ) : (
        <>
          <ul aria-label={t('crashes.list')} className="flex flex-col gap-2">
            {crashes.map((entry) => {
              const name = t('crashes.entry', {
                process: t(PROCESS_NAMES[entry.process]),
                reason: entry.reason,
                at: new Date(entry.at).toLocaleString(),
              });
              return (
                <li
                  key={entry.id}
                  className="flex flex-col gap-1 rounded-md border border-border p-2"
                >
                  <span className="text-sm">{name}</span>
                  <details>
                    <summary className="cursor-default text-xs text-muted">
                      {t('crashes.holds')}
                    </summary>
                    <pre className="mt-1 overflow-x-auto rounded bg-bg p-2 font-mono text-xs">
                      {entryText(entry)}
                    </pre>
                  </details>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={t('crashes.reportOne', { name })}
                      onClick={() => window.open(reportUrl(entry), '_blank', 'noopener')}
                    >
                      {t('crashes.report')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t('crashes.deleteOne', { name })}
                      onClick={() => remove.mutate({ id: entry.id })}
                    >
                      {t('crashes.delete')}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
          <Button
            size="sm"
            variant="secondary"
            className="self-start"
            onClick={() => remove.mutate({ all: true })}
          >
            {t('crashes.deleteAll')}
          </Button>
        </>
      )}
      {(list.error ?? remove.error ?? change.error) && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(list.error ?? remove.error ?? change.error)}
        </p>
      )}
    </>
  );
}
