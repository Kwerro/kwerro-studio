// SPDX-License-Identifier: GPL-3.0-or-later

import { useLayoutEffect, useRef } from 'react';
import { Button } from '@burrowly/ui';
import type { ShellTab } from '../browse/store';
import { useConnectionList } from '../connections/queries';
import { t } from '../i18n';
import { walkHistory } from './history-walk';
import { ShellConfirmDialog } from './shell-confirm-dialog';
import { ShellHistoryPicker } from './shell-history-picker';
import { ShellInput } from './shell-input';
import { ShellOutput } from './shell-output';
import {
  answerConfirm,
  clearOutput,
  forgetHistory,
  restartShell,
  runInput,
  setDraft,
  stopInput,
  useShells,
} from './shell-store';

/** How close to the bottom the output must be scrolled to follow new output. */
const FOLLOW_SLACK_PX = 40;

/** A shell: its output above, its input below, and what can be done to it. */
export function ShellTabView({ tab }: { tab: ShellTab }) {
  const session = useShells((state) => state.sessions[tab.id]);
  const { data } = useConnectionList();
  const connection = data?.connections.find((c) => c.profile.id === tab.connectionId)?.profile;
  const scrollRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const entries = session?.entries;

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller && following.current) scroller.scrollTop = scroller.scrollHeight;
  }, [entries]);

  if (!session) return null;
  const { status } = session;
  const running = status === 'running';
  const ended = status === 'crashed' || status === 'closed' || status === 'failed';

  return (
    <section aria-label={t('shell.label')} className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <h2 className="min-w-0 truncate text-sm font-semibold">
          {t('shell.title', { connection: connection?.name ?? '', database: tab.database })}
        </h2>
        <span role="status" className="text-xs text-muted" data-testid="shell-status">
          {t(`shell.status.${status}`)}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {running && (
            <Button size="sm" variant="secondary" onClick={() => stopInput(tab.id)}>
              {t('shell.stop')}
            </Button>
          )}
          <ShellHistoryPicker
            shellRef={session.ref}
            onPick={(code) => setDraft(tab.id, code)}
            onDeleted={(code) => forgetHistory(tab.id, code)}
          />
          <Button size="sm" variant="ghost" onClick={() => clearOutput(tab.id)}>
            {t('shell.clear')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={status === 'starting' || status === 'waiting'}
            onClick={() => void restartShell(tab.id)}
          >
            {t('shell.restart')}
          </Button>
        </div>
      </div>
      {status === 'waiting' && (
        <div className="flex shrink-0 items-center gap-3 border-b border-border bg-surface px-4 py-2 text-sm">
          <span className="min-w-0 flex-1 text-muted">{t('shell.waiting')}</span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void window.burrowly.connections
                .connect({ id: tab.connectionId })
                .catch(() => undefined)
            }
          >
            {t('details.connect')}
          </Button>
        </div>
      )}
      {ended && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-3 bg-danger-soft px-4 py-2 text-sm text-danger"
        >
          <span className="min-w-0 flex-1">
            {status === 'failed'
              ? t('shell.failed', { message: session.startError ?? '' })
              : t(`shell.banner.${status}`)}
          </span>
          <Button size="sm" variant="secondary" onClick={() => void restartShell(tab.id)}>
            {t('shell.restart')}
          </Button>
        </div>
      )}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          following.current = scrollHeight - scrollTop - clientHeight < FOLLOW_SLACK_PX;
        }}
      >
        {session.entries.length === 0 && session.removed === 0 ? (
          <p className="p-4 text-sm text-muted">{t('shell.empty')}</p>
        ) : (
          <ShellOutput entries={session.entries} removed={session.removed} />
        )}
      </div>
      <div className="flex shrink-0 items-start gap-2 border-t border-border p-2">
        <span aria-hidden className="pt-1 font-mono text-sm text-muted select-none">
          {'>'}
        </span>
        <ShellInput
          value={session.draft}
          onChange={(draft) => setDraft(tab.id, draft)}
          onRun={(code) => {
            following.current = true;
            void runInput(tab.id, code);
          }}
          onHistory={(direction, current) => {
            const latest = useShells.getState().sessions[tab.id];
            if (!latest) return null;
            const step = walkHistory(latest.history, latest.walk, current, direction);
            if (!step) return null;
            setDraft(tab.id, step.text, step.walk);
            return step.text;
          }}
          label={t('shell.input')}
          placeholder={t('shell.placeholder')}
          shellId={session.shellId}
          database={tab.database}
        />
      </div>
      {session.confirm && (
        <ShellConfirmDialog
          key={session.confirm.confirmId}
          write={session.confirm.write}
          onAnswer={(confirmed, confirmation) => answerConfirm(tab.id, confirmed, confirmation)}
        />
      )}
    </section>
  );
}
