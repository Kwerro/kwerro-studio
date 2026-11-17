// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { linesToText, parseCanonical, toJsonLines } from '@burrowly/core';
import type { IndexInfo, StorageStats } from '@burrowly/shared';
import { Button, Menu, type MenuItem } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { formatBytes, formatCount, formatDuration } from '../format';
import { useReadOnly } from '../edit/edit-queries';
import { t, type MessageKey } from '../i18n';
import { useSchema } from '../query/schema-queries';
import { IndexBuildsList } from './index-builds';
import { editRefusal } from './index-edit';
import { CreateIndexDialog, IndexChangeDialog } from './index-dialogs';
import { useCollectionOptions, useCollectionStats, useIndexes } from './info-queries';
import { tokenClasses } from './json-tokens';
import { useBrowseUi, type CollectionTab } from './store';

/** Pretty, coloured Extended JSON (relaxed) for small server documents such as validators. */
function JsonBlock({ text, label }: { text: string; label: string }) {
  const lines = toJsonLines(parseCanonical(text), 'relaxed');
  return (
    <pre
      aria-label={label}
      className="overflow-auto rounded-md border border-border bg-surface p-3 font-mono text-xs leading-5"
    >
      {lines.map((line, index) => (
        <div key={index} style={{ paddingLeft: line.depth * 16 }}>
          {line.tokens.map((token, i) => (
            <span key={i} className={tokenClasses[token.kind]}>
              {token.text}
            </span>
          ))}
        </div>
      ))}
    </pre>
  );
}

/** Relaxed Extended JSON on a single line, e.g. for an index's partial filter. */
function oneLine(text: string): string {
  return linesToText(toJsonLines(parseCanonical(text), 'relaxed'), '').replace(/\n/g, ' ');
}

/** Loading and error states shared by the panels; renders `children` once data is there. */
function Loaded<T>({
  query,
  children,
}: {
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
}) {
  if (query.isError) {
    return (
      <div role="alert" className="flex items-center gap-3 text-sm text-danger">
        {t('panel.failed', { message: errorMessage(query.error) })}
        <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
          {t('page.retry')}
        </Button>
      </div>
    );
  }
  if (query.data === undefined) return <p className="text-sm text-muted">{t('panel.loading')}</p>;
  return <>{children(query.data)}</>;
}

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="text-sm font-semibold">{children}</h3>;
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted">{children}</p>;
}

// Statistics ------------------------------------------------------------------------------------

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-md border border-border bg-surface px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-base font-semibold tabular-nums">{value}</dd>
      {hint && <dd className="text-xs text-muted">{hint}</dd>}
    </div>
  );
}

function StatGrid({ stats }: { stats: StorageStats }) {
  const free = stats.freeStorageSize ?? 0;
  return (
    <dl className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3" data-testid="stats">
      <Stat label={t('stats.documents')} value={formatCount(stats.count)} />
      <Stat label={t('stats.avgSize')} value={formatBytes(stats.avgObjSize)} />
      <Stat
        label={t('stats.dataSize')}
        value={formatBytes(stats.size)}
        hint={t('stats.dataSizeHint')}
      />
      <Stat
        label={t('stats.storageSize')}
        value={formatBytes(stats.storageSize)}
        {...(free > 0 && { hint: t('stats.reusable', { size: formatBytes(free) }) })}
      />
      <Stat label={t('stats.indexes')} value={formatCount(stats.nindexes)} />
      <Stat label={t('stats.indexSize')} value={formatBytes(stats.totalIndexSize)} />
      <Stat label={t('stats.totalSize')} value={formatBytes(stats.totalSize)} />
      {stats.capped && (
        <Stat
          label={t('stats.capped')}
          value={stats.maxSize === undefined ? t('stats.yes') : formatBytes(stats.maxSize)}
          {...(stats.max !== undefined && {
            hint: t('stats.cappedMax', { count: formatCount(stats.max) }),
          })}
        />
      )}
    </dl>
  );
}

export function StatsPanel({ tab }: { tab: CollectionTab }) {
  const isView = tab.type === 'view';
  const stats = useCollectionStats(tab, !isView);
  const options = useCollectionOptions(tab, true);

  return (
    <div className="flex flex-col gap-6">
      {isView ? (
        <Loaded query={options}>
          {({ viewOn, pipeline }) => (
            <section className="flex flex-col gap-2">
              <Heading>{t('view.definition')}</Heading>
              <Note>{t('view.source', { collection: viewOn ?? '' })}</Note>
              {pipeline && <JsonBlock text={pipeline} label={t('view.pipeline')} />}
            </section>
          )}
        </Loaded>
      ) : (
        <Loaded query={stats}>
          {({ stats: totals, shards }) => (
            <section className="flex flex-col gap-3">
              <StatGrid stats={totals} />
              {shards.length > 0 && (
                <table className="w-full max-w-3xl text-left text-sm">
                  <caption className="pb-2 text-left text-sm font-semibold">
                    {t('stats.shards')}
                  </caption>
                  <thead className="text-xs text-muted">
                    <tr>
                      <th className="py-1 font-medium">{t('stats.shard')}</th>
                      <th className="py-1 font-medium">{t('stats.documents')}</th>
                      <th className="py-1 font-medium">{t('stats.dataSize')}</th>
                      <th className="py-1 font-medium">{t('stats.storageSize')}</th>
                    </tr>
                  </thead>
                  <tbody className="tabular-nums">
                    {shards.map(({ shard, stats: s }) => (
                      <tr key={shard} className="border-t border-border">
                        <td className="py-1">{shard}</td>
                        <td className="py-1">{formatCount(s.count)}</td>
                        <td className="py-1">{formatBytes(s.size)}</td>
                        <td className="py-1">{formatBytes(s.storageSize)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}
        </Loaded>
      )}
      {!isView && options.data && options.data.options !== '{}' && (
        <section className="flex flex-col gap-2">
          <Heading>{t('stats.options')}</Heading>
          <JsonBlock text={options.data.options} label={t('stats.options')} />
        </section>
      )}
    </div>
  );
}

// Indexes ---------------------------------------------------------------------------------------

function keyText([field, kind]: [string, string]): string {
  if (kind === '1') return `${field} ↑`;
  if (kind === '-1') return `${field} ↓`;
  return `${field} (${kind})`;
}

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full border border-border px-2 py-0.5 text-[11px] whitespace-nowrap">
      {children}
    </span>
  );
}

type IndexAction =
  | { kind: 'drop' | 'hide' | 'unhide'; name: string }
  | { kind: 'ttl'; name: string; seconds: number | undefined }
  | { kind: 'edit'; index: IndexInfo };

function IndexRow({
  index,
  size,
  readOnly,
  onAction,
}: {
  index: IndexInfo;
  size: number | undefined;
  readOnly: boolean;
  onAction: (action: IndexAction) => void;
}) {
  const offHint = readOnly ? t('edit.off.readOnly') : undefined;
  const editOff = readOnly ? 'edit.off.readOnly' : editRefusal(index);
  const items: MenuItem[] = [
    {
      label: t('indexes.action.edit'),
      onSelect: () => onAction({ kind: 'edit', index }),
      disabled: editOff !== null,
      ...(editOff !== null && { hint: t(editOff) }),
    },
    {
      label: t(index.hidden ? 'indexes.action.unhide' : 'indexes.action.hide'),
      onSelect: () => onAction({ kind: index.hidden ? 'unhide' : 'hide', name: index.name }),
      disabled: readOnly,
      ...(offHint && { hint: offHint }),
    },
    ...(index.key.length === 1
      ? [
          {
            label: t('indexes.action.ttl'),
            onSelect: () =>
              onAction({ kind: 'ttl', name: index.name, seconds: index.expireAfterSeconds }),
            disabled: readOnly,
            ...(offHint && { hint: offHint }),
          },
        ]
      : []),
    {
      label: t('indexes.action.drop'),
      onSelect: () => onAction({ kind: 'drop', name: index.name }),
      destructive: true,
      disabled: readOnly,
      ...(offHint && { hint: offHint }),
    },
  ];
  return (
    <tr className="border-t border-border align-top">
      <td className="py-2 pr-4 font-mono text-xs">
        {index.name}
        {index.partialFilterExpression && (
          <div className="mt-1 text-muted">
            {t('indexes.filter', { filter: oneLine(index.partialFilterExpression) })}
          </div>
        )}
        {index.otherOptions && (
          <div className="mt-1 text-muted">
            {t('indexes.options', { options: oneLine(index.otherOptions) })}
          </div>
        )}
      </td>
      <td className="py-2 pr-4 font-mono text-xs">
        {index.key.map((part, i) => (
          <span key={part[0]} className="whitespace-nowrap">
            {keyText(part)}
            {i < index.key.length - 1 && ', '}
          </span>
        ))}
      </td>
      <td className="py-2 pr-4">
        <span className="flex flex-wrap gap-1">
          {index.unique && <Badge>{t('indexes.unique')}</Badge>}
          {index.sparse && <Badge>{t('indexes.sparse')}</Badge>}
          {index.hidden && <Badge>{t('indexes.hidden')}</Badge>}
          {index.partialFilterExpression && <Badge>{t('indexes.partial')}</Badge>}
          {index.expireAfterSeconds !== undefined && (
            <Badge>
              {t('indexes.ttl', { duration: formatDuration(index.expireAfterSeconds) })}
            </Badge>
          )}
        </span>
      </td>
      <td className="py-2 pr-4 text-xs whitespace-nowrap tabular-nums">
        {size === undefined ? '' : formatBytes(size)}
      </td>
      <td className="py-2 text-xs tabular-nums">
        {index.usage &&
          t(index.usage.ops === 1 ? 'indexes.usageOne' : 'indexes.usage', {
            ops: formatCount(index.usage.ops),
            since: new Date(index.usage.since).toLocaleDateString('en'),
          })}
      </td>
      <td className="py-2 text-right">
        {index.name !== '_id_' && (
          <Menu
            items={items}
            trigger={
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('indexes.actions', { name: index.name })}
              >
                ⋯
              </Button>
            }
          />
        )}
      </td>
    </tr>
  );
}

export function IndexesPanel({ tab }: { tab: CollectionTab }) {
  if (tab.type === 'view') return <Note>{t('indexes.view')}</Note>;
  return <IndexesTable tab={tab} />;
}

function IndexesTable({ tab }: { tab: CollectionTab }) {
  const indexes = useIndexes(tab, true);
  // Sizes come from the statistics; the table shows without them if those fail.
  const stats = useCollectionStats(tab, true);
  const readOnly = useReadOnly(tab.connectionId);
  const [creating, setCreating] = useState(false);
  const [action, setAction] = useState<IndexAction | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Field names for the new index's keys, sampled once the dialog opens.
  const schema = useSchema(tab, creating || action?.kind === 'edit');
  const updateTab = useBrowseUi((ui) => ui.updateTab);
  const openInScript = (statement: string) => {
    setCreating(false);
    updateTab(tab.id, (query) => ({
      editorMode: 'script',
      script: query.script.trim() ? `${query.script.trimEnd()}\n\n${statement}` : statement,
      section: 'documents',
    }));
  };
  return (
    <Loaded query={indexes}>
      {({ indexes: list, usageAvailable }) => (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <Button
              size="sm"
              disabled={readOnly}
              title={readOnly ? t('edit.off.readOnly') : undefined}
              onClick={() => {
                setNotice(null);
                setCreating(true);
              }}
            >
              {t('indexes.new')}
            </Button>
            {notice && (
              <p role="status" className="text-xs text-muted">
                {notice}
              </p>
            )}
          </div>
          <IndexBuildsList tab={tab} readOnly={readOnly} />
          <table className="w-full text-left text-sm" aria-label={t('indexes.label')}>
            <thead className="text-xs text-muted">
              <tr>
                <th className="py-1 pr-4 font-medium">{t('indexes.name')}</th>
                <th className="py-1 pr-4 font-medium">{t('indexes.keys')}</th>
                <th className="py-1 pr-4 font-medium">{t('indexes.properties')}</th>
                <th className="py-1 pr-4 font-medium">{t('indexes.size')}</th>
                <th className="py-1 pr-4 font-medium">{t('indexes.usageHeading')}</th>
                <th className="py-1 font-medium">
                  <span className="sr-only">{t('indexes.actionsHeading')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((index) => (
                <IndexRow
                  key={index.name}
                  index={index}
                  size={stats.data?.stats.indexSizes[index.name]}
                  readOnly={readOnly}
                  onAction={(chosen) => {
                    setNotice(null);
                    setAction(chosen);
                  }}
                />
              ))}
            </tbody>
          </table>
          {!usageAvailable && <Note>{t('indexes.usageUnavailable')}</Note>}
          {creating && (
            <CreateIndexDialog
              tab={tab}
              fields={schema.data?.fields.map((field) => field.path) ?? []}
              onOpenInScript={openInScript}
              onClose={(result) => {
                setCreating(false);
                if (result) setNotice(t(`indexes.done.${result.change}`, { name: result.name }));
              }}
            />
          )}
          {action?.kind === 'edit' && (
            <CreateIndexDialog
              tab={tab}
              fields={schema.data?.fields.map((field) => field.path) ?? []}
              editing={action.index}
              onOpenInScript={(statement) => {
                setAction(null);
                openInScript(statement);
              }}
              onEdited={(name) => setNotice(t('indexes.done.edited', { name }))}
              onClose={() => setAction(null)}
            />
          )}
          {action && action.kind !== 'edit' && (
            <IndexChangeDialog
              tab={tab}
              change={action}
              onClose={(result) => {
                setAction(null);
                if (result) setNotice(t(`indexes.done.${result.change}`, { name: result.name }));
              }}
            />
          )}
        </div>
      )}
    </Loaded>
  );
}

// Validation ------------------------------------------------------------------------------------

export function ValidationPanel({ tab }: { tab: CollectionTab }) {
  const options = useCollectionOptions(tab, tab.type !== 'view');
  if (tab.type === 'view') return <Note>{t('validation.view')}</Note>;
  return (
    <Loaded query={options}>
      {({ validator, validationLevel = 'strict', validationAction = 'error' }) =>
        validator === undefined ? (
          <Note>{t('validation.none')}</Note>
        ) : (
          <div className="flex flex-col gap-4">
            <dl className="flex flex-col gap-2 text-sm">
              <div>
                <dt className="font-semibold">{t('validation.level')}</dt>
                <dd className="text-muted">
                  {t(`validation.level.${validationLevel}` as MessageKey)}
                </dd>
              </div>
              <div>
                <dt className="font-semibold">{t('validation.action')}</dt>
                <dd className="text-muted">
                  {t(`validation.action.${validationAction}` as MessageKey)}
                </dd>
              </div>
            </dl>
            <section className="flex flex-col gap-2">
              <Heading>{t('validation.rules')}</Heading>
              <JsonBlock text={validator} label={t('validation.rules')} />
            </section>
          </div>
        )
      }
    </Loaded>
  );
}
