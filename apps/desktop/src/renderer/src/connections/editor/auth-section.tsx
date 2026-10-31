// SPDX-License-Identifier: GPL-3.0-or-later

import { authMechanisms, canonicalizeHostNameModes, type AuthMechanism } from '@burrowly/shared';
import { Field, Input, RadioGroup, Select } from '@burrowly/ui';
import { t, type MessageKey } from '../../i18n';
import { kerberosUnavailableHint } from '../connection-text';
import {
  PASSWORD_MECHANISMS,
  setMechanismProperty,
  visibleSecrets,
  type EditorState,
} from '../editor-model';
import { useAuthSupport } from '../queries';
import { errorText } from './error-text';
import { SecretField, type SectionProps } from './fields';

/** Mechanisms that always authenticate against `$external`, so the field means nothing. */
const EXTERNAL_MECHANISMS: ReadonlySet<AuthMechanism> = new Set(['GSSAPI', 'MONGODB-AWS']);

export function AuthSection(props: SectionProps) {
  const { state, setState, errors } = props;
  const { mechanism } = state.auth;
  const setAuth = (patch: Partial<EditorState['auth']>) =>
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
              <option key={value} value={value}>
                {t(`auth.mech.${value}`)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {mechanism === 'MONGODB-X509' && <p className="text-sm text-muted">{t('auth.x509Hint')}</p>}

      {mechanism === 'MONGODB-AWS' && <AwsFields {...props} />}
      {mechanism === 'GSSAPI' && <KerberosFields {...props} />}

      {mechanism !== 'none' && !EXTERNAL_MECHANISMS.has(mechanism) && (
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

function AwsFields(props: SectionProps) {
  const { state, setState, errors } = props;
  const { aws } = state.auth;
  const setAws = (patch: Partial<EditorState['auth']['aws']>) =>
    setState((s) => ({ ...s, auth: { ...s.auth, aws: { ...s.auth.aws, ...patch } } }));

  return (
    <>
      <RadioGroup
        legend={t('auth.aws.source')}
        value={aws.source}
        options={[
          { value: 'default', label: t('auth.aws.source.default') },
          { value: 'profile', label: t('auth.aws.source.profile') },
          { value: 'accessKeys', label: t('auth.aws.source.accessKeys') },
        ]}
        onChange={(source) => setAws({ source })}
      />
      {aws.source === 'default' && (
        <p className="text-sm text-muted">{t('auth.aws.defaultHint')}</p>
      )}
      {aws.source === 'profile' && (
        <Field
          label={t('auth.aws.profile')}
          hint={t('auth.aws.profileHint')}
          error={errorText(errors, 'auth.aws.profile')}
        >
          {(control) => (
            <Input
              {...control}
              autoComplete="off"
              spellCheck={false}
              placeholder="default"
              value={aws.profile}
              onChange={(event) => setAws({ profile: event.target.value })}
            />
          )}
        </Field>
      )}
      {aws.source === 'accessKeys' && (
        <>
          <Field label={t('auth.aws.accessKeyId')} error={errorText(errors, 'auth.username')}>
            {(control) => (
              <Input
                {...control}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                value={state.auth.username}
                onChange={(event) =>
                  setState((s) => ({ ...s, auth: { ...s.auth, username: event.target.value } }))
                }
              />
            )}
          </Field>
          <SecretField {...props} kind="password" label={t('auth.aws.secretAccessKey')} />
          <SecretField
            {...props}
            kind="awsSessionToken"
            label={t('auth.aws.sessionToken')}
            hint="auth.aws.sessionTokenHint"
          />
        </>
      )}
    </>
  );
}

function KerberosFields(props: SectionProps) {
  const { state, setState, errors } = props;
  const { auth } = state;
  const support = useAuthSupport().data?.kerberos;
  const setProperty = (key: string, value: string) =>
    setState((s) => setMechanismProperty(s, key, value));
  // Offered where it works, and kept visible when a profile already uses it.
  const passwordOffered = support?.passwordSignIn === true;
  const canonicalize = auth.mechanismProperties['CANONICALIZE_HOST_NAME'] ?? '';
  const canonicalizeValues: string[] = ['', 'forward', 'forwardAndReverse'];
  if (!canonicalizeValues.includes(canonicalize)) canonicalizeValues.push(canonicalize);

  const property = (key: string, label: MessageKey, hint?: MessageKey, placeholder?: string) => (
    <Field
      label={t(label)}
      hint={hint ? t(hint) : undefined}
      error={errorText(errors, `auth.mechanismProperties.${key}`)}
    >
      {(control) => (
        <Input
          {...control}
          spellCheck={false}
          placeholder={placeholder}
          value={auth.mechanismProperties[key] ?? ''}
          onChange={(event) => setProperty(key, event.target.value)}
        />
      )}
    </Field>
  );

  return (
    <>
      {support && !support.available && (
        <p role="alert" className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('auth.kerberos.unavailable')} {t(kerberosUnavailableHint(support.reason))}
        </p>
      )}
      <Field
        label={t('auth.kerberos.principal')}
        hint={t('auth.kerberos.principalHint')}
        error={errorText(errors, 'auth.username')}
      >
        {(control) => (
          <Input
            {...control}
            autoComplete="off"
            spellCheck={false}
            placeholder="alice@EXAMPLE.COM"
            value={auth.username}
            onChange={(event) =>
              setState((s) => ({ ...s, auth: { ...s.auth, username: event.target.value } }))
            }
          />
        )}
      </Field>
      {(passwordOffered || auth.kerberosCredential === 'password') && (
        <RadioGroup
          legend={t('auth.kerberos.credential')}
          value={auth.kerberosCredential}
          options={[
            { value: 'ticket', label: t('auth.kerberos.credential.ticket') },
            {
              value: 'password',
              label: t('auth.kerberos.credential.password'),
              disabled: !passwordOffered,
            },
          ]}
          onChange={(kerberosCredential) =>
            setState((s) => ({ ...s, auth: { ...s.auth, kerberosCredential } }))
          }
        />
      )}
      {auth.kerberosCredential === 'ticket' ? (
        <p className="text-sm text-muted">{t('auth.kerberos.ticketHint')}</p>
      ) : passwordOffered ? (
        visibleSecrets(state).has('password') && (
          <SecretField {...props} kind="password" label={t('auth.kerberos.password')} />
        )
      ) : (
        support && (
          <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
            {t('auth.kerberos.passwordWindowsOnly')}
          </p>
        )
      )}
      {property(
        'SERVICE_NAME',
        'auth.kerberos.serviceName',
        'auth.kerberos.serviceNameHint',
        'mongodb',
      )}
      {property('SERVICE_REALM', 'auth.kerberos.serviceRealm')}
      {property('SERVICE_HOST', 'auth.kerberos.serviceHost', 'auth.kerberos.serviceHostHint')}
      <Field label={t('auth.kerberos.canonicalize')}>
        {(control) => (
          <Select
            {...control}
            value={canonicalize}
            onChange={(event) => setProperty('CANONICALIZE_HOST_NAME', event.target.value)}
          >
            {canonicalizeValues.map((value) => (
              <option key={value} value={value}>
                {value === ''
                  ? t('auth.kerberos.canonicalize.default')
                  : (canonicalizeHostNameModes as readonly string[]).includes(value)
                    ? t(
                        `auth.kerberos.canonicalize.${value as (typeof canonicalizeHostNameModes)[number]}`,
                      )
                    : value}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </>
  );
}
