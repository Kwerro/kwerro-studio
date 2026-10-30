// SPDX-License-Identifier: GPL-3.0-or-later

import { Checkbox, RadioGroup } from '@burrowly/ui';
import { t } from '../../i18n';
import { visibleSecrets } from '../editor-model';
import { errorText } from './error-text';
import { FileField, SecretField, type SectionProps } from './fields';

export function TlsSection(props: SectionProps) {
  const { state, setState, errors } = props;
  const { tls } = state;
  const setTls = (patch: Partial<typeof tls>) =>
    setState((s) => ({ ...s, tls: { ...s.tls, ...patch } }));
  const insecure = tls.allowInvalidCertificates || tls.allowInvalidHostnames;

  return (
    <>
      <RadioGroup
        legend={t('tls.mode')}
        value={tls.mode}
        options={[
          { value: 'default', label: t('tls.mode.default') },
          { value: 'on', label: t('tls.mode.on') },
          { value: 'off', label: t('tls.mode.off') },
        ]}
        onChange={(mode) => setTls({ mode })}
      />
      {tls.mode === 'default' && <p className="-mt-2 text-xs text-muted">{t('tls.defaultHint')}</p>}

      {tls.mode !== 'off' && (
        <>
          <FileField
            label={t('tls.caFile')}
            hint={t('tls.caFileHint')}
            error={errorText(errors, 'tls.caFile')}
            purpose="tlsCaFile"
            value={tls.caFile}
            onChange={(caFile) => setTls({ caFile })}
          />
          <FileField
            label={t('tls.certificateKeyFile')}
            hint={t('tls.certificateKeyFileHint')}
            error={errorText(errors, 'tls.certificateKeyFile')}
            purpose="tlsCertificateKeyFile"
            value={tls.certificateKeyFile}
            onChange={(certificateKeyFile) => setTls({ certificateKeyFile })}
          />
          {visibleSecrets(state).has('tlsCertificateKeyFilePassword') && (
            <SecretField
              {...props}
              kind="tlsCertificateKeyFilePassword"
              label={t('tls.keyPassword')}
            />
          )}
          <div className="flex flex-col gap-2">
            <Checkbox
              label={t('tls.allowInvalidCertificates')}
              checked={tls.allowInvalidCertificates}
              onChange={(event) => setTls({ allowInvalidCertificates: event.target.checked })}
            />
            <Checkbox
              label={t('tls.allowInvalidHostnames')}
              checked={tls.allowInvalidHostnames}
              onChange={(event) => setTls({ allowInvalidHostnames: event.target.checked })}
            />
            {insecure && (
              <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
                {t('tls.insecureHint')}
              </p>
            )}
          </div>
        </>
      )}
    </>
  );
}
