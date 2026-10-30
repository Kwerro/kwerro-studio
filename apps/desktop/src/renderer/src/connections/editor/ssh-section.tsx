// SPDX-License-Identifier: GPL-3.0-or-later

import { Button, Checkbox, Field, Input, RadioGroup } from '@burrowly/ui';
import { t } from '../../i18n';
import { updateSsh, type EditorState } from '../editor-model';
import { errorText } from './error-text';
import { FileField, SecretField, type SectionProps } from './fields';

export function SshSection(props: SectionProps) {
  const { state, setState, errors } = props;
  const { ssh } = state;
  const set = (patch: Partial<EditorState['ssh']>) => setState((s) => updateSsh(s, patch));

  return (
    <>
      <Checkbox
        label={t('ssh.enabled')}
        hint={t('ssh.enabledHint')}
        checked={ssh.enabled}
        onChange={(event) => set({ enabled: event.target.checked })}
      />
      {ssh.enabled && (
        <>
          <div className="flex items-start gap-2">
            <Field className="flex-1" label={t('ssh.host')} error={errorText(errors, 'ssh.host')}>
              {(control) => (
                <Input
                  {...control}
                  spellCheck={false}
                  value={ssh.host}
                  onChange={(event) => set({ host: event.target.value })}
                />
              )}
            </Field>
            <Field className="w-28" label={t('ssh.port')} error={errorText(errors, 'ssh.port')}>
              {(control) => (
                <Input
                  {...control}
                  inputMode="numeric"
                  value={ssh.port}
                  onChange={(event) => set({ port: event.target.value })}
                />
              )}
            </Field>
          </div>
          <Field label={t('ssh.username')} error={errorText(errors, 'ssh.username')}>
            {(control) => (
              <Input
                {...control}
                autoComplete="off"
                spellCheck={false}
                value={ssh.username}
                onChange={(event) => set({ username: event.target.value })}
              />
            )}
          </Field>
          <RadioGroup
            legend={t('ssh.authMethod')}
            value={ssh.authMethod}
            options={[
              { value: 'password', label: t('ssh.auth.password') },
              { value: 'privateKey', label: t('ssh.auth.privateKey') },
              { value: 'agent', label: t('ssh.auth.agent') },
            ]}
            onChange={(authMethod) => set({ authMethod })}
          />
          {ssh.authMethod === 'password' && (
            <SecretField {...props} kind="sshPassword" label={t('ssh.password')} />
          )}
          {ssh.authMethod === 'privateKey' && (
            <>
              <FileField
                label={t('ssh.privateKeyFile')}
                error={errorText(errors, 'ssh.privateKeyFile')}
                purpose="sshPrivateKey"
                value={ssh.privateKeyFile}
                onChange={(privateKeyFile) => set({ privateKeyFile })}
              />
              <SecretField
                {...props}
                kind="sshPassphrase"
                label={t('ssh.passphrase')}
                hint="ssh.passphraseHint"
              />
            </>
          )}
          {ssh.authMethod === 'agent' && <p className="text-sm text-muted">{t('ssh.agentHint')}</p>}

          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium">{t('ssh.hostKey')}</span>
            {ssh.hostKeyFingerprint ? (
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate text-xs" data-testid="ssh-host-key">
                  {t('ssh.hostKeyPinned', { fingerprint: ssh.hostKeyFingerprint })}
                </code>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setState((s) => {
                      const { hostKeyFingerprint: _forgotten, ...rest } = s.ssh;
                      return { ...s, ssh: rest };
                    })
                  }
                >
                  {t('ssh.hostKeyForget')}
                </Button>
              </div>
            ) : (
              <p className="text-xs text-muted">{t('ssh.hostKeyUnpinned')}</p>
            )}
          </div>
        </>
      )}
    </>
  );
}
