// SPDX-License-Identifier: GPL-3.0-or-later

import { Button, Field, Input } from '@burrowly/ui';
import { t } from '../../i18n';
import { errorText } from './error-text';
import type { SectionProps } from './fields';

export function AdvancedSection({ state, setState, errors }: SectionProps) {
  const setOption = (index: number, patch: Partial<{ key: string; value: string }>) =>
    setState((s) => ({
      ...s,
      options: s.options.map((option, i) => (i === index ? { ...option, ...patch } : option)),
    }));

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{t('advanced.options')}</legend>
      <p className="text-xs text-muted">{t('advanced.optionsHint')}</p>
      {state.options.map((option, index) => (
        <div key={index} className="flex items-start gap-2">
          <Field
            className="flex-1"
            label={<span className="sr-only">{t('advanced.key')}</span>}
            error={errorText(errors, `options.${index}.key`)}
          >
            {(control) => (
              <Input
                {...control}
                className="font-mono"
                spellCheck={false}
                placeholder={t('advanced.key')}
                value={option.key}
                onChange={(event) => setOption(index, { key: event.target.value })}
              />
            )}
          </Field>
          <Field
            className="flex-1"
            label={<span className="sr-only">{t('advanced.value')}</span>}
            error={errorText(errors, `options.${index}.value`)}
          >
            {(control) => (
              <Input
                {...control}
                className="font-mono"
                spellCheck={false}
                placeholder={t('advanced.value')}
                value={option.value}
                onChange={(event) => setOption(index, { value: event.target.value })}
              />
            )}
          </Field>
          <Button
            variant="ghost"
            aria-label={t('advanced.remove', { number: String(index + 1) })}
            onClick={() =>
              setState((s) => ({ ...s, options: s.options.filter((_, i) => i !== index) }))
            }
          >
            ✕
          </Button>
        </div>
      ))}
      <Button
        variant="secondary"
        size="sm"
        className="self-start"
        onClick={() => setState((s) => ({ ...s, options: [...s.options, { key: '', value: '' }] }))}
      >
        {t('advanced.add')}
      </Button>
    </fieldset>
  );
}
