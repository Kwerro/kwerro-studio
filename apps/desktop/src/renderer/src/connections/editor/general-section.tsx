// SPDX-License-Identifier: GPL-3.0-or-later

import { Button, Checkbox, Field, Input, RadioGroup } from '@burrowly/ui';
import { t } from '../../i18n';
import { errorText } from './error-text';
import type { SectionProps } from './fields';

const DEFAULT_PORT = '27017';

export function GeneralSection({ state, setState, errors }: SectionProps) {
  const srv = state.scheme === 'mongodb+srv';
  const setHost = (index: number, patch: Partial<{ host: string; port: string }>) =>
    setState((s) => ({
      ...s,
      hosts: s.hosts.map((host, i) => (i === index ? { ...host, ...patch } : host)),
    }));

  return (
    <>
      <RadioGroup
        legend={t('general.scheme')}
        value={state.scheme}
        options={[
          { value: 'mongodb', label: t('general.scheme.standard') },
          { value: 'mongodb+srv', label: t('general.scheme.srv') },
        ]}
        onChange={(scheme) =>
          setState((s) => ({
            ...s,
            scheme,
            // SRV takes one host and no port; standard hosts get the default port back.
            hosts:
              scheme === 'mongodb+srv'
                ? [{ host: s.hosts[0]?.host ?? '', port: '' }]
                : s.hosts.map((host) => ({ ...host, port: host.port || DEFAULT_PORT })),
          }))
        }
      />

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('general.hosts')}</legend>
        {errors['hosts'] && <p className="text-xs text-danger">{errorText(errors, 'hosts')}</p>}
        {state.hosts.map((host, index) => (
          <div key={index} className="flex items-start gap-2">
            <Field
              className="flex-1"
              label={<span className="sr-only">{t('general.host')}</span>}
              error={errorText(errors, `hosts.${index}.host`)}
            >
              {(control) => (
                <Input
                  {...control}
                  spellCheck={false}
                  placeholder={t('general.host')}
                  value={host.host}
                  onChange={(event) => setHost(index, { host: event.target.value })}
                />
              )}
            </Field>
            {!srv && (
              <Field
                className="w-28"
                label={<span className="sr-only">{t('general.port')}</span>}
                error={errorText(errors, `hosts.${index}.port`)}
              >
                {(control) => (
                  <Input
                    {...control}
                    inputMode="numeric"
                    placeholder={t('general.port')}
                    value={host.port}
                    onChange={(event) => setHost(index, { port: event.target.value })}
                  />
                )}
              </Field>
            )}
            {state.hosts.length > 1 && (
              <Button
                variant="ghost"
                aria-label={t('general.removeHost', { number: String(index + 1) })}
                onClick={() =>
                  setState((s) => ({ ...s, hosts: s.hosts.filter((_, i) => i !== index) }))
                }
              >
                ✕
              </Button>
            )}
          </div>
        ))}
        {!srv && (
          <Button
            variant="secondary"
            size="sm"
            className="self-start"
            onClick={() =>
              setState((s) => ({ ...s, hosts: [...s.hosts, { host: '', port: DEFAULT_PORT }] }))
            }
          >
            {t('general.addHost')}
          </Button>
        )}
      </fieldset>

      <div className="grid grid-cols-2 gap-4">
        <Field label={t('general.replicaSet')} hint={t('general.replicaSetHint')}>
          {(control) => (
            <Input
              {...control}
              spellCheck={false}
              value={state.replicaSet}
              onChange={(event) => setState((s) => ({ ...s, replicaSet: event.target.value }))}
            />
          )}
        </Field>
        <Field label={t('general.defaultDatabase')}>
          {(control) => (
            <Input
              {...control}
              spellCheck={false}
              value={state.defaultDatabase}
              onChange={(event) => setState((s) => ({ ...s, defaultDatabase: event.target.value }))}
            />
          )}
        </Field>
      </div>

      {!srv && (
        <Checkbox
          label={t('general.directConnection')}
          hint={t('general.directConnectionHint')}
          checked={state.directConnection}
          onChange={(event) => setState((s) => ({ ...s, directConnection: event.target.checked }))}
        />
      )}
    </>
  );
}
