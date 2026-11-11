// SPDX-License-Identifier: GPL-3.0-or-later

import { explainVerbosities, type ExplainVerbosity } from '@burrowly/shared';
import { Button } from '@burrowly/ui';
import { t } from '../i18n';

const modifierKey = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl';

/**
 * Explain, with how much to explain: the plan only, the plan with what it
 * did (the default), or every plan tried. Ctrl/Cmd+Shift+E in the editors
 * does the same.
 */
export function ExplainButton({
  verbosity,
  onVerbosityChange,
  onExplain,
}: {
  verbosity: ExplainVerbosity;
  onVerbosityChange: (verbosity: ExplainVerbosity) => void;
  onExplain: () => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <Button
        size="sm"
        variant="secondary"
        title={t('explain.buttonHint', { key: modifierKey })}
        onClick={onExplain}
      >
        {t('explain.button')}
      </Button>
      <select
        aria-label={t('explain.verbosityLabel')}
        value={verbosity}
        onChange={(event) => onVerbosityChange(event.target.value as ExplainVerbosity)}
        className="bw-select h-7 rounded-md border border-control-border bg-surface pl-1 text-xs focus-visible:outline-2 focus-visible:outline-focus"
      >
        {explainVerbosities.map((option) => (
          <option key={option} value={option}>
            {t(`explain.verbosityShort.${option}`)}
          </option>
        ))}
      </select>
    </div>
  );
}
