// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonValue, EJsonMode } from '@burrowly/core';
import { cn } from '@burrowly/ui';
import { formatCount } from '../format';
import { t } from '../i18n';
import { copyDocument } from './copy-menu';

/**
 * Copies a whole document, shown while the pointer is over its row (its
 * parent must have the `group` class). The keyboard has Copy document in the
 * row's menu, so the button stays out of the Tab order.
 */
export function CopyDocumentButton({
  document,
  number,
  mode,
  className,
}: {
  document: BsonValue;
  /** The document's number in the results, as its row shows it. */
  number: number;
  mode: EJsonMode;
  className?: string;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={t('copy.documentNumbered', { number: formatCount(number) })}
      title={t('copy.document')}
      onClick={(event) => {
        event.stopPropagation();
        void copyDocument(document, mode);
      }}
      className={cn(
        'shrink-0 rounded border border-border bg-surface px-1.5 font-sans text-[11px] leading-4 text-muted',
        'opacity-0 group-hover:opacity-100 hover:text-text focus-visible:opacity-100',
        'focus-visible:outline-2 focus-visible:outline-focus',
        className,
      )}
    >
      {t('copy.button')}
    </button>
  );
}
