// SPDX-License-Identifier: GPL-3.0-or-later

import { useId, useState, type ReactNode } from 'react';
import type { CollectionOpenMode, Theme } from '@burrowly/shared';
import { Button, Dialog, RadioGroup } from '@burrowly/ui';
import { runCommand, useCommand } from '../commands/registry';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { useChangeSettings, useSettings } from './queries';

/** Settings (Mod+,): one dialog, a section per subject. */
export function SettingsDialog() {
  const [open, setOpen] = useState(false);
  useCommand('settings.open', () => setOpen(true));
  return (
    <Dialog open={open} onOpenChange={setOpen} title={t('settings.title')} size="lg">
      {open && <SettingsBody onShortcuts={() => setOpen(false)} />}
    </Dialog>
  );
}

function SettingsBody({ onShortcuts }: { onShortcuts: () => void }) {
  const settings = useSettings();
  const change = useChangeSettings();
  return (
    <div className="flex flex-col gap-6">
      <Section title={t('settings.appearance')}>
        <RadioGroup<Theme>
          legend={t('settings.theme')}
          value={settings.theme}
          options={[
            { value: 'system', label: t('settings.theme.system') },
            { value: 'light', label: t('settings.theme.light') },
            { value: 'dark', label: t('settings.theme.dark') },
          ]}
          onChange={(theme) => change.mutate({ theme })}
        />
        <p className="text-xs text-muted">{t('settings.theme.hint')}</p>
      </Section>
      <Section title={t('settings.editor')}>
        <RadioGroup<CollectionOpenMode>
          legend={t('settings.openMode')}
          value={settings.collectionOpenMode}
          options={[
            { value: 'fields', label: t('settings.openMode.fields') },
            { value: 'script', label: t('settings.openMode.script') },
          ]}
          onChange={(collectionOpenMode) => change.mutate({ collectionOpenMode })}
        />
        <p className="text-xs text-muted">{t('settings.openMode.hint')}</p>
      </Section>
      <Section title={t('settings.keyboard')}>
        <p className="text-sm text-muted">{t('settings.keyboard.hint')}</p>
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            onShortcuts();
            requestAnimationFrame(() => runCommand('help.shortcuts'));
          }}
        >
          {t('settings.keyboard.show')}
        </Button>
      </Section>
      {change.error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(change.error)}
        </p>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-sm font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}
