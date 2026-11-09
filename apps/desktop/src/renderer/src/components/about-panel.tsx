// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useState } from 'react';
import type { AppInfo } from '@burrowly/shared';
import { t } from '../i18n';
import { errorMessage } from '../error-message';

/** The notices, with every license text; the same file ships inside the app's resources. */
const NOTICES_URL = 'https://github.com/Burrowly-DB/burrowly/blob/main/THIRD_PARTY_NOTICES.md';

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
    <section
      className="rounded-lg border border-border bg-surface p-4"
      aria-labelledby="about-heading"
    >
      <h3 id="about-heading" className="mb-3 font-semibold">
        {t('about.heading')}
      </h3>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {t('error.generic', { message: error })}
        </p>
      )}
      {!info && !error && <p className="text-sm text-muted">{t('about.loading')}</p>}
      {info && (
        <dl
          className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm [&_dd]:font-mono [&_dt]:text-muted"
          data-testid="app-info"
        >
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
      <p className="mt-3 text-sm">
        {/* Opened in the system browser: main hands https links to the OS. */}
        <a
          href={NOTICES_URL}
          target="_blank"
          rel="noreferrer"
          className="text-accent-text underline underline-offset-2"
        >
          {t('about.notices')}
        </a>
        <span className="text-muted"> · {t('about.noticesDetail')}</span>
      </p>
    </section>
  );
}
