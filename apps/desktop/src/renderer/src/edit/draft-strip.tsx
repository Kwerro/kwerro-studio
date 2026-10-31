// SPDX-License-Identifier: GPL-3.0-or-later

import { inlineLiteralText } from '@burrowly/core';
import { Button } from '@burrowly/ui';
import { t, type MessageKey } from '../i18n';
import type { InlineEditing } from './inline-editing';

const PROBLEMS: Record<'conflict' | 'gone', MessageKey> = {
  conflict: 'edit.strip.conflict',
  gone: 'edit.strip.gone',
};

/** Lists the documents with unsaved changes, with Save all and Discard all. */
export function DraftStrip({ inline }: { inline: InlineEditing }) {
  const { drafts, saving } = inline;
  if (drafts.length === 0) return null;
  const count = String(drafts.length);
  return (
    <div
      role="region"
      aria-label={t('edit.strip.label')}
      className="flex shrink-0 flex-col gap-1 border-b border-border bg-warning-soft px-4 py-1.5 text-xs"
    >
      <div className="flex items-center gap-2">
        <span className="text-warning">
          {t(drafts.length === 1 ? 'edit.strip.one' : 'edit.strip.many', { count })}
        </span>
        <Button size="sm" onClick={inline.saveAll} disabled={saving} className="ml-auto">
          {saving ? t('edit.document.saving') : t('edit.strip.saveAll')}
        </Button>
        <Button size="sm" variant="secondary" onClick={inline.discardAll} disabled={saving}>
          {t('edit.strip.discardAll')}
        </Button>
      </div>
      {drafts
        .filter((draft) => draft.problem)
        .map((draft) => (
          <p key={draft.key} role="alert" className="flex items-center gap-2 text-danger">
            <span className="truncate">
              {draft.collection} {inlineLiteralText(draft.id)}:{' '}
              {draft.problem?.kind === 'failed'
                ? t('edit.document.failed', { message: draft.problem.message })
                : t(PROBLEMS[draft.problem?.kind ?? 'conflict'])}
            </span>
            <Button size="sm" variant="secondary" onClick={() => inline.discard(draft.key)}>
              {t('edit.strip.discard')}
            </Button>
          </p>
        ))}
    </div>
  );
}
