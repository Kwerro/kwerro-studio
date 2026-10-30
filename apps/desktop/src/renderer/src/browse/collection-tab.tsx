// SPDX-License-Identifier: GPL-3.0-or-later

import { useConnectionList } from '../connections/queries';
import { t } from '../i18n';
import type { CollectionTab } from './store';

/** One open collection. The document views arrive with the next slices. */
export function CollectionTabView({ tab }: { tab: CollectionTab }) {
  const { data } = useConnectionList();
  const connection = data?.connections.find((c) => c.profile.id === tab.connectionId)?.profile;

  return (
    <section className="flex flex-col gap-4 p-6">
      <header className="flex flex-col gap-1">
        <p className="text-xs font-semibold tracking-wide text-muted uppercase">
          {t(`collection.type.${tab.type}`)}
        </p>
        <h2 className="text-xl font-semibold break-all">
          {tab.database}.{tab.collection}
        </h2>
        {connection && (
          <p className="text-sm text-muted">
            {t('collection.on', { connection: connection.name })}
          </p>
        )}
      </header>
      <p className="text-sm text-muted">{t('collection.placeholder')}</p>
    </section>
  );
}
