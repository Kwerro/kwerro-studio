// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import type { SecretKind, SecretStorageStatus } from '@burrowly/shared';
import { Button, Checkbox, Field, Input } from '@burrowly/ui';
import { t } from '../i18n';
import { secretLabels } from './connection-text';

/** Asks for a secret that is not saved, to connect once or save it too. */
export function SecretPrompt({
  kind,
  secretStorage,
  onSubmit,
}: {
  kind: SecretKind;
  secretStorage: SecretStorageStatus;
  onSubmit: (value: string, remember: boolean) => void;
}) {
  const [value, setValue] = useState('');
  const [remember, setRemember] = useState(false);
  const canSave = secretStorage !== 'unavailable';
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (value) onSubmit(value, canSave && remember);
      }}
    >
      <Field label={t('prompt.heading', { secret: t(secretLabels[kind]) })}>
        {(control) => (
          <div className="flex gap-2">
            <Input
              {...control}
              type="password"
              autoComplete="off"
              autoFocus
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
            <Button type="submit" disabled={!value}>
              {t('prompt.connect')}
            </Button>
          </div>
        )}
      </Field>
      <Checkbox
        label={t('prompt.remember')}
        hint={canSave ? undefined : t('prompt.rememberUnavailable')}
        disabled={!canSave}
        checked={canSave && remember}
        onChange={(event) => setRemember(event.target.checked)}
      />
    </form>
  );
}
