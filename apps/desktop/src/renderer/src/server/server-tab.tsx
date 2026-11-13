// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  maskedCommand,
  parseCanonical,
  serverStatusSummary,
  statusRates,
  type StatusCounter,
} from '@burrowly/core';
import {
  operationKinds,
  statusPollSeconds,
  type CurrentOpsFilter,
  type Operation,
  type OperationKind,
  type ServerStatusResponse,
  type StatusPollSeconds,
} from '@burrowly/shared';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Input,
  Select,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
} from '@burrowly/ui';
import { DocumentTreeView } from '../browse/document-tree-view';
import { cancellable } from '../browse/document-queries';
import { browseKey } from '../browse/queries';
import { useBrowseUi, type ServerSection, type ServerTab } from '../browse/store';
import { NotConnected } from '../connections/not-connected';
import { useConnectionList } from '../connections/queries';
import { useConnectionState } from '../connections/store';
import { isConnectionOpen } from '../sessions/reconnect';
import { useReadOnly } from '../edit/edit-queries';
import { errorMessage } from '../error-message';
import { formatBytes, formatCount, formatDuration } from '../format';
import { t } from '../i18n';
import { UsersSection } from './users-section';
import { useTabActive } from '../browse/tab-activity';

/*
 * A connection's server tab: its status, polled at a safe interval, and the
 * operations running on it, with killOp. One per connection, opened from the
 * connection's menu in the sidebar.
 */

/** The latest status, and the one before it. */
interface PolledStatus {
  latest: ServerStatusResponse;
  previous?: ServerStatusResponse;
}

const SHOWN_SECTIONS: readonly ServerSection[] = ['status', 'operations', 'users'];

export function ServerTabView({ tab }: { tab: ServerTab }) {
  const setSection = useBrowseUi((ui) => ui.setServerSection);
  const connection = useConnectionList().data?.connections.find(
    (entry) => entry.profile.id === tab.connectionId,
  )?.profile;
  const { status } = useConnectionState(tab.connectionId);
  return (
    <section aria-label={t('server.label')} className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 px-4 pt-3">
        <h2 className="text-base font-semibold">
          {t('server.heading', { connection: connection?.name ?? '' })}
        </h2>
      </header>
      {/* A server tab of a session opened again waits, like the others, for its connection. */}
      {!isConnectionOpen(status) ? (
        <NotConnected connectionId={tab.connectionId} />
      ) : (
        <Tabs
          value={tab.section}
          onValueChange={(section) => setSection(tab.id, section as ServerSection)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList aria-label={t('server.sections')} className="shrink-0 px-4">
            {SHOWN_SECTIONS.map((section) => (
              <TabsTrigger key={section} value={section}>
                {t(`server.section.${section}`)}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="status" className="min-h-0 flex-1 overflow-auto px-4 pb-6">
            <StatusSection connectionId={tab.connectionId} />
          </TabsContent>
          <TabsContent value="operations" className="min-h-0 flex-1 overflow-auto px-4 pb-6">
            <OperationsSection connectionId={tab.connectionId} />
          </TabsContent>
          <TabsContent value="users" className="min-h-0 flex-1 overflow-auto px-4 pb-6">
            <UsersSection tab={tab} />
          </TabsContent>
        </Tabs>
      )}
    </section>
  );
}

function PollSelect<T extends number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted">
      {label}
      <Select
        value={String(value)}
        onChange={(event) => onChange(Number(event.target.value) as T)}
        className="w-28"
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option === 0
              ? t('server.poll.off')
              : t('server.poll.every', { seconds: String(option) })}
          </option>
        ))}
      </Select>
    </label>
  );
}

// Status ------------------------------------------------------------------------------------------

const RATE_ROWS: { counter: StatusCounter; bytes?: boolean }[] = [
  { counter: 'insert' },
  { counter: 'query' },
  { counter: 'update' },
  { counter: 'delete' },
  { counter: 'getmore' },
  { counter: 'command' },
  { counter: 'requests' },
  { counter: 'bytesIn', bytes: true },
  { counter: 'bytesOut', bytes: true },
  { counter: 'assertsRegular' },
  { counter: 'assertsWarning' },
  { counter: 'assertsUser' },
];

function Card({ title, rows }: { title: string; rows: [string, string | undefined][] }) {
  const shown = rows.filter((row): row is [string, string] => row[1] !== undefined);
  if (shown.length === 0) return null;
  return (
    <section aria-label={title} className="rounded-md border border-border p-3">
      <h3 className="mb-2 text-xs font-semibold text-muted uppercase">{title}</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {shown.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="font-mono tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const count = (value: number | undefined) => (value === undefined ? undefined : formatCount(value));
const bytes = (value: number | undefined) => (value === undefined ? undefined : formatBytes(value));
const megabytes = (value: number | undefined) =>
  value === undefined ? undefined : formatBytes(value * 1024 * 1024);

function StatusSection({ connectionId }: { connectionId: string }) {
  const [poll, setPoll] = useState<StatusPollSeconds>(5);
  // A hidden tab stays mounted; it stops polling until it shows again.
  const active = useTabActive();
  const [raw, setRaw] = useState(false);
  const queryClient = useQueryClient();
  const statusKey = [...browseKey(connectionId), 'server', 'status'] as const;
  const status = useQuery({
    queryKey: statusKey,
    // Each poll keeps the one before, so the counters can be read as rates.
    queryFn: async ({ signal }): Promise<PolledStatus> => {
      const latest = await cancellable(signal, (requestId) =>
        window.burrowly.ops.serverStatus({ requestId, connectionId }),
      );
      const previous = queryClient.getQueryData<PolledStatus>(statusKey)?.latest;
      return previous ? { latest, previous } : { latest };
    },
    refetchInterval: poll === 0 || !active ? false : poll * 1000,
    // Polling stops while the window is hidden, and on errors.
    refetchIntervalInBackground: false,
    retry: false,
  });
  const parsed = useMemo(
    () => (status.data ? parseCanonical(status.data.latest.status) : undefined),
    [status.data],
  );
  const summary = useMemo(() => (parsed ? serverStatusSummary(parsed) : undefined), [parsed]);
  const rates = useMemo(() => {
    const previous = status.data?.previous;
    if (!previous || !summary) return undefined;
    return statusRates(serverStatusSummary(parseCanonical(previous.status)), summary);
  }, [status.data, summary]);
  const mongos = summary?.process?.startsWith('mongos') === true;

  return (
    <div className="flex flex-col gap-3 pt-3" data-testid="server-status">
      <div className="flex flex-wrap items-center gap-3">
        <PollSelect
          label={t('server.poll.label')}
          value={poll}
          options={statusPollSeconds}
          onChange={setPoll}
        />
        <Button size="sm" variant="secondary" onClick={() => void status.refetch()}>
          {t('server.refresh')}
        </Button>
        <Button size="sm" variant="ghost" aria-pressed={raw} onClick={() => setRaw((was) => !was)}>
          {t('server.raw')}
        </Button>
        {status.isFetching && (
          <span role="status" className="text-xs text-muted">
            {t('server.reading')}
          </span>
        )}
      </div>
      {status.error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(status.error)}
        </p>
      )}
      {summary && (
        <>
          <p className="text-sm" data-testid="server-identity">
            {[
              summary.host,
              summary.version && t('server.version', { version: summary.version }),
              summary.process,
              summary.uptimeSeconds !== undefined &&
                t('server.uptime', { duration: formatDuration(summary.uptimeSeconds) }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {mongos && <p className="text-xs text-muted">{t('server.mongosNote')}</p>}
          {summary.replicaSet && (
            <p className="text-xs text-muted">
              {t('server.replicaNote', { me: summary.replicaSet.me ?? summary.host ?? '' })}
            </p>
          )}
        </>
      )}
      {raw && parsed ? (
        <div className="h-[32rem] rounded-md border border-border">
          <DocumentTreeView documents={[parsed]} firstNumber={1} />
        </div>
      ) : (
        summary && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            <Card
              title={t('server.card.connections')}
              rows={[
                [t('server.connections.current'), count(summary.connections?.current)],
                [t('server.connections.available'), count(summary.connections?.available)],
                [t('server.connections.active'), count(summary.connections?.active)],
                [t('server.connections.created'), count(summary.connections?.totalCreated)],
              ]}
            />
            <Card
              title={t('server.card.rates')}
              rows={RATE_ROWS.map(({ counter, bytes: isBytes }) => {
                const rate = rates?.[counter];
                return [
                  t(`server.counter.${counter}`),
                  rate === undefined
                    ? t('server.rateWaiting')
                    : isBytes
                      ? t('server.perSecond', { value: formatBytes(rate) })
                      : t('server.perSecond', { value: formatCount(Math.round(rate * 10) / 10) }),
                ];
              })}
            />
            <Card
              title={t('server.card.memory')}
              rows={[
                [t('server.memory.resident'), megabytes(summary.memory?.residentMb)],
                [t('server.memory.virtual'), megabytes(summary.memory?.virtualMb)],
                [t('server.cache.used'), bytes(summary.cache?.usedBytes)],
                [t('server.cache.dirty'), bytes(summary.cache?.dirtyBytes)],
                [t('server.cache.max'), bytes(summary.cache?.maxBytes)],
              ]}
            />
            <Card
              title={t('server.card.load')}
              rows={[
                [t('server.queue.readers'), count(summary.queues?.readers)],
                [t('server.queue.writers'), count(summary.queues?.writers)],
                [t('server.active.readers'), count(summary.activeClients?.readers)],
                [t('server.active.writers'), count(summary.activeClients?.writers)],
              ]}
            />
            {summary.replicaSet && (
              <Card
                title={t('server.card.replicaSet')}
                rows={[
                  [t('server.replica.name'), summary.replicaSet.name],
                  [
                    t('server.replica.state'),
                    summary.replicaSet.writablePrimary
                      ? t('server.replica.primary')
                      : summary.replicaSet.secondary
                        ? t('server.replica.secondary')
                        : t('server.replica.other'),
                  ],
                  [t('server.replica.primaryHost'), summary.replicaSet.primary],
                  [t('server.replica.members'), summary.replicaSet.hosts.join(', ') || undefined],
                ]}
              />
            )}
          </div>
        )
      )}
    </div>
  );
}

// Operations --------------------------------------------------------------------------------------

const OPS_POLL = [0, 2, 5, 10] as const;
type OpsPoll = (typeof OPS_POLL)[number];

/** How long an operation has run, as a person reads it. */
function running(ms: number | undefined): string {
  if (ms === undefined) return '';
  return ms < 1000
    ? t('server.ops.ms', { ms: formatCount(Math.round(ms)) })
    : formatDuration(ms / 1000);
}

function OperationsSection({ connectionId }: { connectionId: string }) {
  const [namespace, setNamespace] = useState('');
  const [kinds, setKinds] = useState<OperationKind[]>([]);
  const [minSeconds, setMinSeconds] = useState('');
  const [mine, setMine] = useState(false);
  const [idle, setIdle] = useState(false);
  const [poll, setPoll] = useState<OpsPoll>(0);
  const active = useTabActive();
  const [selected, setSelected] = useState<string | null>(null);
  const [killing, setKilling] = useState<Operation | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const readOnly = useReadOnly(connectionId);

  const filter = useMemo((): CurrentOpsFilter => {
    const seconds = Number(minSeconds);
    return {
      ...(namespace.trim() && { namespace: namespace.trim() }),
      ...(kinds.length > 0 && { kinds }),
      ...(minSeconds.trim() && Number.isInteger(seconds) && seconds > 0 && { minSeconds: seconds }),
      ...(mine && { mine }),
      ...(idle && { idle }),
    };
  }, [namespace, kinds, minSeconds, mine, idle]);
  const ops = useQuery({
    queryKey: [...browseKey(connectionId), 'server', 'operations', filter] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.ops.current({ requestId, connectionId, filter }),
      ),
    refetchInterval: poll === 0 || !active ? false : poll * 1000,
    refetchIntervalInBackground: false,
    retry: false,
    staleTime: Infinity,
  });
  const list = ops.data?.operations ?? [];
  const shown = list.find((operation) => String(operation.opid) === selected);

  const kill = async (operation: Operation) => {
    setKilling(null);
    try {
      await window.burrowly.edit.killOp({
        connectionId,
        opid: operation.opid,
        expected: { kind: operation.kind, namespace: operation.namespace ?? null },
      });
      setNotice({ text: t('server.ops.killed', { opid: String(operation.opid) }), error: false });
      setSelected(null);
    } catch (error: unknown) {
      setNotice({ text: errorMessage(error), error: true });
    }
    void ops.refetch();
  };

  return (
    <div className="flex flex-col gap-3 pt-3" data-testid="server-operations">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-muted">
          {t('server.ops.namespace')}
          <Input
            value={namespace}
            placeholder={t('server.ops.namespacePlaceholder')}
            onChange={(event) => setNamespace(event.target.value)}
            className="w-56"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted">
          {t('server.ops.minSeconds')}
          <Input
            inputMode="numeric"
            value={minSeconds}
            onChange={(event) => setMinSeconds(event.target.value)}
            className="w-24"
          />
        </label>
        <Checkbox
          label={t('server.ops.mine')}
          checked={mine}
          onChange={(event) => setMine(event.target.checked)}
        />
        <Checkbox
          label={t('server.ops.idle')}
          checked={idle}
          onChange={(event) => setIdle(event.target.checked)}
        />
        <PollSelect
          label={t('server.poll.label')}
          value={poll}
          options={OPS_POLL}
          onChange={setPoll}
        />
        <Button size="sm" variant="secondary" onClick={() => void ops.refetch()}>
          {t('server.refresh')}
        </Button>
      </div>
      <fieldset className="flex flex-wrap gap-3">
        <legend className="mb-1 text-xs text-muted">{t('server.ops.kinds')}</legend>
        {operationKinds.map((kind) => (
          <Checkbox
            key={kind}
            label={t(`server.ops.kind.${kind}`)}
            checked={kinds.includes(kind)}
            onChange={(event) => {
              const on = event.target.checked;
              setKinds((was) => (on ? [...was, kind] : was.filter((other) => other !== kind)));
            }}
          />
        ))}
      </fieldset>
      {ops.error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(ops.error)}
        </p>
      )}
      {notice && (
        <p
          role={notice.error ? 'alert' : 'status'}
          className={cn('text-xs', notice.error ? 'text-danger' : 'text-muted')}
        >
          {notice.text}
        </p>
      )}
      {ops.data && (
        <p className="text-xs text-muted" data-testid="server-ops-count">
          {t(ops.data.truncated ? 'server.ops.countMore' : 'server.ops.count', {
            count: formatCount(list.length),
          })}
          {ops.data.scope === 'own' && ` ${t('server.ops.ownOnly')}`}
        </p>
      )}
      {list.length > 0 && (
        <table className="w-full text-left text-sm" aria-label={t('server.ops.label')}>
          <thead className="text-xs text-muted">
            <tr>
              <th className="py-1 pr-3 font-medium">{t('server.ops.col.kind')}</th>
              <th className="py-1 pr-3 font-medium">{t('server.ops.col.namespace')}</th>
              <th className="py-1 pr-3 font-medium">{t('server.ops.col.running')}</th>
              <th className="py-1 pr-3 font-medium">{t('server.ops.col.who')}</th>
              <th className="py-1 font-medium">{t('server.ops.col.what')}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((operation) => {
              const id = String(operation.opid);
              return (
                <tr
                  key={`${operation.shard ?? ''}:${id}`}
                  className={cn('border-t border-border align-top', id === selected && 'bg-hover')}
                >
                  <td className="py-1 pr-3">
                    <button
                      type="button"
                      aria-pressed={id === selected}
                      aria-label={t('server.ops.select', {
                        kind: operation.kind,
                        namespace: operation.namespace ?? '',
                      })}
                      onClick={() => setSelected(id === selected ? null : id)}
                      className="font-mono text-xs underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                    >
                      {operation.kind}
                    </button>
                  </td>
                  <td className="py-1 pr-3 font-mono text-xs break-all">{operation.namespace}</td>
                  <td className="py-1 pr-3 text-xs tabular-nums">{running(operation.runningMs)}</td>
                  <td className="py-1 pr-3 text-xs">
                    {[operation.users.join(', '), operation.appName].filter(Boolean).join(' · ')}
                  </td>
                  <td className="py-1 text-xs">
                    {operation.commandName && (
                      <span className="font-mono">{operation.commandName}</span>
                    )}
                    {operation.burrowly && (
                      <span className="ml-2 text-muted">{t('server.ops.burrowly')}</span>
                    )}
                    {operation.internal && (
                      <span className="ml-2 text-muted">{t('server.ops.internal')}</span>
                    )}
                    {operation.waitingForLock && (
                      <span className="ml-2 text-warning">{t('server.ops.waitingForLock')}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {shown && (
        <OperationDetails operation={shown} readOnly={readOnly} onKill={() => setKilling(shown)} />
      )}
      {killing && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setKilling(null);
          }}
          title={t('server.ops.killTitle', { opid: String(killing.opid) })}
          description={[
            t('server.ops.killWhat', {
              kind: killing.kind,
              namespace: killing.namespace ?? t('server.ops.noNamespace'),
            }),
            !killing.mine && t('server.ops.killOthers', { users: killing.users.join(', ') }),
            killing.internal && t('server.ops.killInternal'),
            t('server.ops.killStays'),
          ]
            .filter(Boolean)
            .join(' ')}
          confirmLabel={t('server.ops.kill')}
          cancelLabel={t('indexes.cancel')}
          destructive
          onConfirm={() => void kill(killing)}
        />
      )}
    </div>
  );
}

function OperationDetails({
  operation,
  readOnly,
  onKill,
}: {
  operation: Operation;
  readOnly: boolean;
  onKill: () => void;
}) {
  const [values, setValues] = useState(false);
  const command = useMemo(
    () => (operation.command ? parseCanonical(operation.command) : undefined),
    [operation.command],
  );
  const facts: [string, string | undefined][] = [
    [t('server.ops.opid'), String(operation.opid)],
    [t('server.ops.shard'), operation.shard],
    [t('server.ops.description'), operation.description],
    [t('server.ops.client'), operation.client],
    [t('server.ops.plan'), operation.planSummary],
    [t('server.ops.message'), operation.message],
    [
      t('server.ops.progress'),
      operation.progress &&
        t('server.ops.progressOf', {
          done: formatCount(operation.progress.done),
          total: formatCount(operation.progress.total),
        }),
    ],
  ];
  return (
    <section
      aria-label={t('server.ops.details')}
      className="flex flex-col gap-2 rounded-md border border-border p-3"
      data-testid="operation-details"
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        {facts.map(
          ([label, value]) =>
            value !== undefined && (
              <div key={label} className="contents">
                <dt className="text-muted">{label}</dt>
                <dd className="font-mono break-all">{value}</dd>
              </div>
            ),
        )}
      </dl>
      {operation.commandHidden === 'password' ? (
        <p className="text-xs text-muted">{t('server.ops.passwordHidden')}</p>
      ) : (
        command && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted">{t('server.ops.command')}</span>
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={values}
                onClick={() => setValues((was) => !was)}
              >
                {t(values ? 'server.ops.hideValues' : 'server.ops.showValues')}
              </Button>
              {operation.commandCut && (
                <span className="text-xs text-muted">{t('server.ops.commandCut')}</span>
              )}
            </div>
            {values ? (
              <pre
                className="max-h-64 overflow-auto rounded-md border border-border bg-bg px-2 py-1 font-mono text-xs"
                data-testid="operation-command-values"
              >
                {JSON.stringify(JSON.parse(operation.command ?? '{}'), null, 2)}
              </pre>
            ) : (
              <pre
                className="overflow-x-auto rounded-md border border-border bg-bg px-2 py-1 font-mono text-xs whitespace-pre-wrap"
                data-testid="operation-command"
              >
                {maskedCommand(command)}
              </pre>
            )}
          </div>
        )
      )}
      <div>
        <Button
          size="sm"
          variant="danger"
          disabled={readOnly || operation.killPending}
          title={readOnly ? t('edit.off.readOnly') : undefined}
          onClick={onKill}
        >
          {t('server.ops.kill')}
        </Button>
      </div>
    </section>
  );
}
