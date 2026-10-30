// SPDX-License-Identifier: GPL-3.0-or-later

import { AboutPanel } from './components/about-panel';
import { PingPanel } from './components/ping-panel';
import { t } from './i18n';

export function App() {
  return (
    <main className="app">
      <header className="app__header">
        <h1>{t('app.title')}</h1>
        <p className="app__tagline">{t('app.tagline')}</p>
      </header>
      <div className="app__panels">
        <AboutPanel />
        <PingPanel />
      </div>
    </main>
  );
}
