// SPDX-License-Identifier: GPL-3.0-or-later

import { authMechanisms, type AuthMechanism } from '@burrowly/shared';
import { Field, Input, Select } from '@burrowly/ui';
import { t } from '../../i18n';
import { PASSWORD_MECHANISMS, visibleSecrets } from '../editor-model';
import { errorText } from './error-text';
import { SecretField, type SectionProps } from './fields';

/** Modelled, but not connectable until the Enterprise authentication milestone. */
const NOT_YET_SUPPORTED: ReadonlySet<AuthMechanism> = new Set(['GSSAPI', 'MONGODB-AWS']);

export function AuthSection(props: SectionProps) {
  const { state, setState, errors } = props;
  const { mechanism } = state.auth;
  const setAuth = (patch: Partial<typeof state.auth>) =>
    setState((s) => ({ ...s, auth: { ...s.auth, ...patch } }));

  return (
    <>
      <Field label={t('auth.mechanism')}>
        {(control) => (
          <Select
            {...control}
            value={mechanism}
            onChange={(event) => setAuth({ mechanism: event.target.value as AuthMechanism })}
          >
            {authMechanisms.map((value) => (
              <option
                key={value}
                value={value}
                disabled={NOT_YET_SUPPORTED.has(value) && value !== mechanism}
              >
                {t(`auth.mech.${value}`)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {NOT_YET_SUPPORTED.has(mechanism) && (
        <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('auth.notYetSupported')}
        </p>
      )}
      {mechanism === 'MONGODB-X509' && <p className="text-sm text-muted">{t('auth.x509Hint')}</p>}

      {mechanism !== 'none' && (
        <>
          <Field
            label={
              PASSWORD_MECHANISMS.has(mechanism) ? t('auth.username') : t('auth.usernameOptional')
            }
            error={errorText(errors, 'auth.username')}
          >
            {(control) => (
              <Input
                {...control}
                autoComplete="off"
                spellCheck={false}
                value={state.auth.username}
                onChange={(event) => setAuth({ username: event.target.value })}
              />
            )}
          </Field>
          {visibleSecrets(state).has('password') && (
            <SecretField {...props} kind="password" label={t('auth.password')} />
          )}
          <Field label={t('auth.authSource')} hint={t('auth.authSourceHint')}>
            {(control) => (
              <Input
                {...control}
                spellCheck={false}
                placeholder="admin"
                value={state.auth.authSource}
                onChange={(event) => setAuth({ authSource: event.target.value })}
              />
            )}
          </Field>
        </>
      )}
    </>
  );
}
