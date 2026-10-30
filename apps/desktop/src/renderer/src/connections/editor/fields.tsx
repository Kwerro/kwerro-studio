// SPDX-License-Identifier: GPL-3.0-or-later

import type { Dispatch, ReactNode, SetStateAction } from 'react';
import type { FilePurpose, SecretKind, SecretStorageStatus } from '@burrowly/shared';
import { Button, Field, Input } from '@burrowly/ui';
import { t, type MessageKey } from '../../i18n';
import type { EditorState, FieldErrors } from '../editor-model';

/** What every editor section receives. */
export interface SectionProps {
  state: EditorState;
  setState: Dispatch<SetStateAction<EditorState>>;
  errors: FieldErrors;
  secretStorage: SecretStorageStatus;
}

export function SecretField({
  kind,
  label,
  hint,
  state,
  setState,
  secretStorage,
}: Pick<SectionProps, 'state' | 'setState' | 'secretStorage'> & {
  kind: SecretKind;
  label: string;
  hint?: MessageKey;
}) {
  const input = state.secrets[kind];
  const set = (patch: Partial<typeof input>) =>
    setState((s) => ({
      ...s,
      secrets: { ...s.secrets, [kind]: { ...s.secrets[kind], ...patch } },
    }));

  let message: string;
  if (input.clear) message = t('secret.forgotten');
  else if (secretStorage === 'unavailable') message = t('secret.cannotSave');
  else message = t(hint ?? 'secret.optional');

  return (
    <Field label={label} hint={message}>
      {(control) => (
        <div className="flex gap-2">
          <Input
            {...control}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={input.value}
            placeholder={input.saved && !input.clear ? t('secret.savedPlaceholder') : ''}
            onChange={(event) => set({ value: event.target.value, clear: false })}
          />
          {input.saved &&
            (input.clear ? (
              <Button variant="ghost" onClick={() => set({ clear: false })}>
                {t('secret.undo')}
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => set({ clear: true, value: '' })}>
                {t('secret.forget')}
              </Button>
            ))}
        </div>
      )}
    </Field>
  );
}

export function FileField({
  label,
  hint,
  error,
  value,
  onChange,
  purpose,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | undefined;
  value: string;
  onChange: (path: string) => void;
  purpose: FilePurpose;
}) {
  const browse = async () => {
    const { path } = await window.burrowly.dialog.openFile({ purpose });
    if (path) onChange(path);
  };
  return (
    <Field label={label} hint={hint} error={error}>
      {(control) => (
        <div className="flex gap-2">
          <Input
            {...control}
            className="font-mono"
            spellCheck={false}
            value={value}
            placeholder={t('file.placeholder')}
            onChange={(event) => onChange(event.target.value)}
          />
          <Button variant="secondary" onClick={() => void browse()}>
            {t('file.browse')}
          </Button>
        </div>
      )}
    </Field>
  );
}
