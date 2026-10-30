// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useState } from 'react';
import type { AppInfo } from '@burrowly/shared';
import { t } from '../i18n';
import { errorMessage } from '../error-message';

export function AboutPanel() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    window.burrowly.app
      .getInfo()
      .then((result) => {
        if (!cancelled) setInfo(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section className="panel" aria-labelledby="about-heading">
      <h2 id="about-heading">{t('about.heading')}</h2>
      {error && (
        <p role="alert" className="panel__error">
          {t('error.generic', { message: error })}
        </p>
      )}
      {!info && !error && <p>{t('about.loading')}</p>}
      {info && (
        <dl className="facts" data-testid="app-info">
          <dt>{t('about.version')}</dt>
          <dd data-testid="app-version">{info.version}</dd>
          <dt>{t('about.platform')}</dt>
          <dd>
            {info.platform} ({info.arch})
          </dd>
          <dt>{t('about.electron')}</dt>
          <dd>{info.versions.electron}</dd>
          <dt>{t('about.chrome')}</dt>
          <dd>{info.versions.chrome}</dd>
          <dt>{t('about.node')}</dt>
          <dd>{info.versions.node}</dd>
        </dl>
      )}
    </section>
  );
}
