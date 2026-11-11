// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { enabledPipelineText } from '@burrowly/core';
import type { CompareSide } from '@burrowly/shared';
import { Button, Checkbox, Dialog, Field, RadioGroup, Select } from '@burrowly/ui';
import { collectionsQuery, databasesQuery } from '../browse/queries';
import { collectionKey, isCollectionTab, useBrowseUi, type CollectionTab } from '../browse/store';
import { useConnectionList } from '../connections/queries';
import { useConnectionsUi } from '../connections/store';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { isConnectionOpen } from '../sessions/reconnect';
import { sideLabel, startCompare, useCompareUi, type SideChoice } from './compare-store';

/** Where a side's documents come from: the whole collection, or what its open tab has. */
type Source = 'collection' | 'query' | 'pipeline';

interface SideState extends SideChoice {
  source: Source;
}

const sourceText = (kind: 'query' | 'pipeline') =>
  t(kind === 'query' ? 'compare.source.queryShort' : 'compare.source.pipelineShort');

/** The open tab of a side's collection, whose query or pipeline it can use. */
function tabOf(side: SideChoice): CollectionTab | undefined {
  const id = collectionKey(side.connectionId, side.database, side.collection);
  return useBrowseUi
    .getState()
    .tabs.filter(isCollectionTab)
    .find((tab) => tab.id === id);
}

/** A side as main takes it; the query and pipeline are the tab's text, as typed. */
function requestSide(side: SideState): CompareSide {
  const base = {
    connectionId: side.connectionId,
    database: side.database,
    collection: side.collection,
  };
  const tab = tabOf(side);
  if (side.source === 'query' && tab) return { ...base, query: tab.draft };
  if (side.source === 'pipeline' && tab) {
    const { pipeline } = tab;
    return {
      ...base,
      pipeline: pipeline.mode === 'raw' ? pipeline.raw : enabledPipelineText(pipeline.stages),
    };
  }
  return base;
}

/**
 * Sets up a compare: two sides (a connection, a database and a collection
 * each; any two connections) and what makes documents differ. Compare only
 * reads. A side can use its collection's open tab: the query as typed in
 * Fields mode, or the pipeline.
 */
export function CompareDialog() {
  const setup = useCompareUi((ui) => ui.setup);
  const close = useCompareUi((ui) => ui.closeSetup);
  return (
    <Dialog
      open={setup !== null}
      onOpenChange={(open) => !open && close()}
      title={t('compare.title')}
      description={t('compare.description')}
      size="lg"
    >
      {setup && <CompareForm initialLeft={setup.left} onDone={close} />}
    </Dialog>
  );
}

function CompareForm({
  initialLeft,
  onDone,
}: {
  initialLeft: SideChoice | null;
  onDone: () => void;
}) {
  const states = useConnectionsUi((ui) => ui.states);
  const connections = (useConnectionList().data?.connections ?? []).filter((connection) =>
    isConnectionOpen(states[connection.profile.id]?.status),
  );
  const first = connections[0]?.profile.id ?? '';
  const start: SideState = {
    connectionId: initialLeft?.connectionId ?? first,
    database: initialLeft?.database ?? '',
    collection: initialLeft?.collection ?? '',
    source: 'collection',
  };
  const [left, setLeft] = useState<SideState>(start);
  const [right, setRight] = useState<SideState>({ ...start, collection: '' });
  const [keyOrder, setKeyOrder] = useState(false);
  const [numberTypes, setNumberTypes] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = [left, right].every(
    (side) => side.connectionId && side.database && side.collection,
  );

  if (connections.length === 0) {
    return <p className="text-sm text-muted">{t('compare.connectFirst')}</p>;
  }

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || busy) return;
        setBusy(true);
        setError(null);
        const request = {
          left: requestSide(left),
          right: requestSide(right),
          options: { keyOrder, numberTypes },
        };
        void startCompare(request, {
          left: sideLabel(request.left, sourceText),
          right: sideLabel(request.right, sourceText),
        })
          .then(onDone)
          .catch((cause: unknown) => setError(errorMessage(cause)))
          .finally(() => setBusy(false));
      }}
    >
      <div className="grid gap-5 md:grid-cols-2">
        <SidePicker
          legend={t('compare.left')}
          side={left}
          connections={connections.map((c) => c.profile)}
          onChange={setLeft}
        />
        <SidePicker
          legend={t('compare.right')}
          side={right}
          connections={connections.map((c) => c.profile)}
          onChange={setRight}
        />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('compare.options')}</legend>
        <Checkbox
          label={t('compare.numberTypes')}
          hint={t('compare.numberTypesHint')}
          checked={numberTypes}
          onChange={(event) => setNumberTypes(event.target.checked)}
        />
        <Checkbox
          label={t('compare.keyOrder')}
          hint={t('compare.keyOrderHint')}
          checked={keyOrder}
          onChange={(event) => setKeyOrder(event.target.checked)}
        />
      </fieldset>
      <p className="text-xs text-muted">{t('compare.readsOnly')}</p>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>
          {t('compare.cancel')}
        </Button>
        <Button type="submit" disabled={!ready || busy}>
          {t('compare.start')}
        </Button>
      </div>
    </form>
  );
}

function SidePicker({
  legend,
  side,
  connections,
  onChange,
}: {
  legend: string;
  side: SideState;
  connections: { id: string; name: string }[];
  onChange: (side: SideState) => void;
}) {
  const databases = useQuery({
    ...databasesQuery(side.connectionId),
    enabled: side.connectionId !== '',
  });
  const collections = useQuery({
    ...collectionsQuery(side.connectionId, side.database),
    enabled: side.connectionId !== '' && side.database !== '',
  });
  const tab = side.collection ? tabOf(side) : undefined;
  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="mb-1 text-sm font-semibold">{legend}</legend>
      <Field label={t('compare.connection')}>
        {(control) => (
          <Select
            {...control}
            value={side.connectionId}
            onChange={(event) =>
              onChange({
                connectionId: event.target.value,
                database: '',
                collection: '',
                source: 'collection',
              })
            }
          >
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label={t('compare.database')}>
        {(control) => (
          <Select
            {...control}
            value={side.database}
            onChange={(event) =>
              onChange({
                ...side,
                database: event.target.value,
                collection: '',
                source: 'collection',
              })
            }
          >
            <option value="">{t('compare.choose')}</option>
            {(databases.data?.databases ?? []).map(({ name }) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label={t('compare.collection')}>
        {(control) => (
          <Select
            {...control}
            value={side.collection}
            disabled={side.database === ''}
            onChange={(event) =>
              onChange({ ...side, collection: event.target.value, source: 'collection' })
            }
          >
            <option value="">{t('compare.choose')}</option>
            {(collections.data?.collections ?? []).map(({ name }) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <RadioGroup<Source>
        legend={t('compare.source')}
        value={side.source}
        options={[
          { value: 'collection', label: t('compare.source.collection') },
          { value: 'query', label: t('compare.source.query'), disabled: !tab },
          { value: 'pipeline', label: t('compare.source.pipeline'), disabled: !tab },
        ]}
        onChange={(source) => onChange({ ...side, source })}
      />
      <p className="text-xs text-muted">
        {tab ? t('compare.sourceHint') : t('compare.sourceNoTab')}
      </p>
    </fieldset>
  );
}
