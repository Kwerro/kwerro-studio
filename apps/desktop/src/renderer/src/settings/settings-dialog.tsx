// SPDX-License-Identifier: GPL-3.0-or-later

import { useId, useState, type ReactNode } from 'react';
import type { CollectionOpenMode, Theme } from '@burrowly/shared';
import { Button, Dialog, RadioGroup } from '@burrowly/ui';
import { runCommand, useCommand } from '../commands/registry';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { CrashSection } from './crash-section';
import { SessionSection } from './session-section';
import { useChangeSettings, useSettings } from './queries';
import { UpdateSection } from './update-section';

/** The privacy policy, in the repository. */
const PRIVACY_URL = 'https://github.com/Burrowly-DB/burrowly/blob/main/PRIVACY.md';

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
      <Section title={t('settings.sessions')}>
        <SessionSection />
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
      <Section title={t('settings.updates')}>
        <UpdateSection />
      </Section>
      <Section title={t('settings.crashes')}>
        <CrashSection />
      </Section>
      <Section title={t('settings.privacy')}>
        <p className="text-sm text-muted">{t('settings.privacy.text')}</p>
        <a
          href={PRIVACY_URL}
          target="_blank"
          rel="noreferrer"
          className="self-start text-sm text-primary underline underline-offset-2"
        >
          {t('settings.privacy.link')}
        </a>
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
