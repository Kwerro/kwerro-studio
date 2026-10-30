// SPDX-License-Identifier: GPL-3.0-or-later

import { Button } from '@burrowly/ui';
import { useConnectionsUi } from '../connections/store';
import { t } from '../i18n';
import { AboutPanel } from './about-panel';
import { PingPanel } from './ping-panel';

export function Welcome() {
  const openEditor = useConnectionsUi((ui) => ui.openEditor);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 p-8">
      <section className="flex flex-col items-start gap-3" aria-labelledby="welcome-heading">
        <h2 id="welcome-heading" className="text-2xl font-semibold">
          {t('welcome.heading')}
        </h2>
        <p className="text-muted">{t('welcome.body')}</p>
        <Button onClick={() => openEditor({ kind: 'new' })}>{t('welcome.new')}</Button>
      </section>
      <section aria-labelledby="diagnostics-heading" className="flex flex-col gap-3">
        <h2
          id="diagnostics-heading"
          className="text-sm font-semibold tracking-wide text-muted uppercase"
        >
          {t('welcome.diagnostics')}
        </h2>
        <div className="grid gap-4 md:grid-cols-2">
          <AboutPanel />
          <PingPanel />
        </div>
      </section>
    </div>
  );
}
