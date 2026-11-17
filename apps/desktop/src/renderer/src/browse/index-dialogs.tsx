// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { checkIndexSpec, defaultIndexName, indexScriptText } from '@burrowly/core';
import {
  indexKeyKinds,
  type IndexChange,
  type IndexInfo,
  type IndexKeyKind,
  type IndexPreviewResponse,
  type IndexRunResponse,
  type IndexSpec,
} from '@burrowly/shared';
import { Button, Checkbox, Dialog, Field, Input, Select } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';
import { collectionQueryKey } from './document-queries';
import { useIndexBuilds } from './index-build-queries';
import { BuildProgress } from './index-builds';
import { specOfIndex } from './index-edit';
import type { CollectionTab } from './store';

/*
 * The Indexes section's changes: a new index, and dropping, hiding, showing
 * or changing the TTL of one. Each is previewed by main first (what it does,
 * how it is confirmed), then run once; a build can be stopped, which leaves
 * no index. The same change as Script mode writes it is shown, to copy or
 * open in Script mode.
 */

type Step =
  | { state: 'idle' }
  | { state: 'previewing' }
  | { state: 'previewed'; preview: IndexPreviewResponse }
  | { state: 'running'; preview: IndexPreviewResponse; requestId: string }
  | { state: 'failed'; message: string; preview?: IndexPreviewResponse };

/** Preview, confirm, run and Stop for one change; refreshes the tab's indexes when it ran. */
function useIndexChange(tab: CollectionTab, onDone: (result: IndexRunResponse) => void) {
  const [step, setStep] = useState<Step>({ state: 'idle' });
  const queryClient = useQueryClient();
  const running = useRef<string | null>(null);
  useEffect(
    () => () => {
      // A build still running when the dialog goes is left to finish; only Stop stops it.
      running.current = null;
    },
    [],
  );

  const preview = async (change: IndexChange) => {
    setStep({ state: 'previewing' });
    try {
      const shown = await window.burrowly.edit.indexPreview({
        connectionId: tab.connectionId,
        database: tab.database,
        collection: tab.collection,
        change,
      });
      setStep({ state: 'previewed', preview: shown });
    } catch (error: unknown) {
      setStep({ state: 'failed', message: errorMessage(error) });
    }
  };

  const run = async (confirmation?: string) => {
    if (step.state !== 'previewed') return;
    const requestId = crypto.randomUUID();
    running.current = requestId;
    setStep({ state: 'running', preview: step.preview, requestId });
    try {
      const result = await window.burrowly.edit.indexRun({
        previewId: step.preview.previewId,
        requestId,
        ...(confirmation !== undefined && { confirmation }),
      });
      void queryClient.invalidateQueries({ queryKey: collectionQueryKey(tab) });
      if (running.current === requestId) onDone(result);
    } catch (error: unknown) {
      void queryClient.invalidateQueries({ queryKey: collectionQueryKey(tab) });
      // A preview runs once: after a failure, review again to retry.
      setStep({ state: 'failed', message: errorMessage(error) });
    } finally {
      if (running.current === requestId) running.current = null;
    }
  };

  const stop = () => {
    if (step.state === 'running') void window.burrowly.edit.cancel({ requestId: step.requestId });
  };

  return { step, preview, run, stop, reset: () => setStep({ state: 'idle' }) };
}

type EditStep =
  | { state: 'idle' }
  | { state: 'previewing' }
  | { state: 'previewed'; drop: IndexPreviewResponse }
  | { state: 'running'; phase: 'drop' | 'build' | 'restore'; requestId: string }
  | { state: 'failed'; message: string };

/**
 * Editing an index: the server cannot change one in place, so it is dropped
 * and built again from the form. Review previews the drop (it asks for the
 * name typed); Save drops it, then builds the new one. If that build fails
 * or is stopped, the index as it was is built again, and the user is told.
 */
function useIndexEdit(tab: CollectionTab, original: IndexSpec, onDone: (name: string) => void) {
  const [step, setStep] = useState<EditStep>({ state: 'idle' });
  const queryClient = useQueryClient();
  const target = {
    connectionId: tab.connectionId,
    database: tab.database,
    collection: tab.collection,
  };
  const refresh = () => void queryClient.invalidateQueries({ queryKey: collectionQueryKey(tab) });

  const review = async (name: string) => {
    setStep({ state: 'previewing' });
    try {
      const drop = await window.burrowly.edit.indexPreview({
        ...target,
        change: { kind: 'drop', name },
      });
      setStep({ state: 'previewed', drop });
    } catch (error: unknown) {
      setStep({ state: 'failed', message: errorMessage(error) });
    }
  };

  const build = async (spec: IndexSpec, phase: 'build' | 'restore') => {
    const shown = await window.burrowly.edit.indexPreview({
      ...target,
      change: { kind: 'create', spec },
    });
    const requestId = crypto.randomUUID();
    setStep({ state: 'running', phase, requestId });
    return window.burrowly.edit.indexRun({ previewId: shown.previewId, requestId });
  };

  const save = async (spec: IndexSpec, typed: string) => {
    if (step.state !== 'previewed') return;
    const dropId = crypto.randomUUID();
    setStep({ state: 'running', phase: 'drop', requestId: dropId });
    try {
      await window.burrowly.edit.indexRun({
        previewId: step.drop.previewId,
        requestId: dropId,
        confirmation: typed,
      });
    } catch (error: unknown) {
      refresh();
      setStep({
        state: 'failed',
        message: t('indexes.edit.dropFailed', { message: errorMessage(error) }),
      });
      return;
    }
    try {
      const result = await build(spec, 'build');
      refresh();
      onDone(result.name);
    } catch (error: unknown) {
      const message = errorMessage(error);
      try {
        await build(original, 'restore');
        refresh();
        setStep({ state: 'failed', message: t('indexes.edit.restored', { message }) });
      } catch (again: unknown) {
        refresh();
        setStep({
          state: 'failed',
          message: t('indexes.edit.lost', { message, again: errorMessage(again) }),
        });
      }
    }
  };

  // Stopping the new build brings the old index back.
  const stop = () => {
    if (step.state === 'running' && step.phase === 'build') {
      void window.burrowly.edit.cancel({ requestId: step.requestId });
    }
  };

  return { step, review, save, stop, reset: () => setStep({ state: 'idle' }) };
}

/** What main said the change does. */
function PreviewFacts({ preview }: { preview: IndexPreviewResponse }) {
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="index-preview">
      {preview.kind === 'create' && preview.documents !== null && (
        <p>{t('indexes.preview.reads', { count: formatCount(preview.documents) })}</p>
      )}
      {preview.ttl && (
        <p>
          {preview.ttl.from === null
            ? t('indexes.preview.ttlNew', { to: formatCount(preview.ttl.to) })
            : t('indexes.preview.ttlFromTo', {
                from: formatCount(preview.ttl.from),
                to: formatCount(preview.ttl.to),
              })}
        </p>
      )}
      {preview.notes.length > 0 && (
        <ul className="flex flex-col gap-1">
          {preview.notes.map((note) => (
            <li key={note} className="rounded bg-warning-soft px-2 py-1 text-xs text-warning">
              {t(`indexes.note.${note}`)}
            </li>
          ))}
        </ul>
      )}
      <Statement text={preview.statement} />
    </div>
  );
}

function Statement({ text }: { text: string }) {
  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="text-xs text-muted">{t('indexes.asScript')}</figcaption>
      <pre
        className="overflow-x-auto rounded-md border border-border bg-bg px-2 py-1 font-mono text-xs whitespace-pre-wrap"
        data-testid="index-statement"
      >
        {text}
      </pre>
    </figure>
  );
}

function StepMessage({ step }: { step: Step }) {
  if (step.state === 'previewing') {
    return (
      <p role="status" className="text-xs text-muted">
        {t('indexes.reviewing')}
      </p>
    );
  }
  if (step.state === 'running') {
    return (
      <p role="status" className="text-xs text-muted">
        {step.preview.kind === 'create' ? t('indexes.building') : t('indexes.changing')}
      </p>
    );
  }
  if (step.state === 'failed') {
    return (
      <p role="alert" className="text-sm text-danger">
        {step.message}
      </p>
    );
  }
  return null;
}

function EditStepMessage({ step }: { step: EditStep }) {
  if (step.state === 'previewing') {
    return (
      <p role="status" className="text-xs text-muted">
        {t('indexes.reviewing')}
      </p>
    );
  }
  if (step.state === 'running') {
    return (
      <p role="status" className="text-xs text-muted">
        {t(`indexes.edit.phase.${step.phase}`)}
      </p>
    );
  }
  if (step.state === 'failed') {
    return (
      <p role="alert" className="text-sm text-danger">
        {step.message}
      </p>
    );
  }
  return null;
}

interface KeyRow {
  id: number;
  field: string;
  kind: IndexKeyKind;
}

/**
 * A new index: its keys (fields and kinds) and options, checked as typed,
 * with the same index as Script mode writes it below. Review asks main what
 * it does; Build runs it, and Stop aborts the build.
 */
export function CreateIndexDialog({
  tab,
  fields,
  editing,
  onClose,
  onEdited,
  onOpenInScript,
}: {
  tab: CollectionTab;
  /** Field names known from a sample, offered for the keys. */
  fields: string[];
  /** An index to change: the form starts as it is, and saving drops it and builds it again. */
  editing?: IndexInfo;
  onClose: (result: IndexRunResponse | null) => void;
  /** The edited index was built again under this name. */
  onEdited?: (name: string) => void;
  onOpenInScript: (statement: string) => void;
}) {
  // The index as it is: the form starts from it, and it is built again if the edit fails.
  const [original] = useState(() => (editing ? specOfIndex(editing) : undefined));
  const nextId = useRef(original?.keys.length ?? 1);
  const [keys, setKeys] = useState<KeyRow[]>(() =>
    original ? original.keys.map((key, id) => ({ id, ...key })) : [{ id: 0, field: '', kind: '1' }],
  );
  const [name, setName] = useState(original?.name ?? '');
  const [unique, setUnique] = useState(original?.unique ?? false);
  const [sparse, setSparse] = useState(original?.sparse ?? false);
  const [hidden, setHidden] = useState(original?.hidden ?? false);
  const [expires, setExpires] = useState(original?.expireAfterSeconds !== undefined);
  const [ttl, setTtl] = useState(String(original?.expireAfterSeconds ?? 3600));
  const [partial, setPartial] = useState(original?.partialFilterExpression ?? '');
  const [collation, setCollation] = useState(original?.collation ?? '');
  const [projection, setProjection] = useState(original?.wildcardProjection ?? '');
  const [weights, setWeights] = useState(original?.weights ?? '');
  const [language, setLanguage] = useState(original?.defaultLanguage ?? '');
  const [typed, setTyped] = useState('');
  const change = useIndexChange(tab, (result) => onClose(result));
  const editFlow = useIndexEdit(tab, original ?? { keys: [] }, (built) => {
    onEdited?.(built);
    onClose(null);
  });
  const { step } = change;
  const editStep = editFlow.step;
  // While it builds, its progress, found by the request id in its comment.
  const buildingId =
    step.state === 'running'
      ? step.requestId
      : editStep.state === 'running' && editStep.phase !== 'drop'
        ? editStep.requestId
        : undefined;
  const builds = useIndexBuilds(tab, buildingId !== undefined);
  const building =
    buildingId === undefined
      ? undefined
      : builds.data?.find((build) => build.requestId === buildingId);

  const spec = useMemo((): IndexSpec => {
    const ttlSeconds = Number(ttl);
    return {
      keys: keys.map(({ field, kind }) => ({ field: field.trim(), kind })),
      ...(name.trim() && { name: name.trim() }),
      ...(unique && { unique }),
      ...(sparse && { sparse }),
      ...(hidden && { hidden }),
      ...(expires && { expireAfterSeconds: ttl.trim() === '' ? -1 : ttlSeconds }),
      ...(partial.trim() && { partialFilterExpression: partial }),
      ...(collation.trim() && { collation }),
      ...(projection.trim() && { wildcardProjection: projection }),
      ...(weights.trim() && { weights }),
      ...(language.trim() && { defaultLanguage: language.trim() }),
    };
  }, [
    keys,
    name,
    unique,
    sparse,
    hidden,
    expires,
    ttl,
    partial,
    collation,
    projection,
    weights,
    language,
  ]);
  const problems = useMemo(() => checkIndexSpec(spec), [spec]);
  const statement = useMemo(() => indexScriptText(tab.collection, spec), [tab.collection, spec]);
  const keyProblem = (index: number) => problems.find((problem) => problem.key === index);
  const otherProblems = problems.filter((problem) => problem.key === undefined);
  // Typing again after a review means reviewing again.
  const edited = () => {
    if (step.state === 'previewed' || step.state === 'failed') change.reset();
    if (editStep.state === 'previewed' || editStep.state === 'failed') editFlow.reset();
  };
  const busy =
    step.state === 'previewing' ||
    step.state === 'running' ||
    editStep.state === 'previewing' ||
    editStep.state === 'running';
  const dropPreview = editStep.state === 'previewed' ? editStep.drop : undefined;
  const confirmName = dropPreview?.confirm.by === 'name' ? dropPreview.confirm.name : editing?.name;

  const setKey = (id: number, update: Partial<KeyRow>) => {
    edited();
    setKeys((rows) => rows.map((row) => (row.id === id ? { ...row, ...update } : row)));
  };
  const listId = `index-fields-${tab.id}`;

  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(open) => {
        if (!open && step.state !== 'running' && editStep.state !== 'running') onClose(null);
      }}
      title={
        editing
          ? t('indexes.edit.title', { name: editing.name })
          : t('indexes.create.title', { collection: tab.collection })
      }
      description={editing ? t('indexes.edit.description') : t('indexes.create.description')}
      footer={
        editing ? (
          <div className="ml-auto flex gap-2">
            {editStep.state === 'running' ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={editStep.phase !== 'build'}
                onClick={editFlow.stop}
              >
                {t('indexes.stop')}
              </Button>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => onClose(null)}>
                {t('indexes.cancel')}
              </Button>
            )}
            {dropPreview ? (
              <Button
                size="sm"
                variant="danger"
                disabled={typed !== confirmName}
                onClick={() => void editFlow.save(spec, typed)}
              >
                {t('indexes.edit.save')}
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={busy || problems.length > 0}
                onClick={() => void editFlow.review(editing.name)}
              >
                {t('indexes.review')}
              </Button>
            )}
          </div>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onOpenInScript(statement)}
              disabled={busy}
            >
              {t('indexes.openInScript')}
            </Button>
            <div className="ml-auto flex gap-2">
              {step.state === 'running' ? (
                <Button size="sm" variant="secondary" onClick={change.stop}>
                  {t('indexes.stop')}
                </Button>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => onClose(null)}>
                  {t('indexes.cancel')}
                </Button>
              )}
              {step.state === 'previewed' ? (
                <Button size="sm" onClick={() => void change.run()}>
                  {t('indexes.create.build')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={busy || problems.length > 0}
                  onClick={() => void change.preview({ kind: 'create', spec })}
                >
                  {t('indexes.review')}
                </Button>
              )}
            </div>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4">
        {editing && (
          <p role="note" className="rounded bg-warning-soft px-3 py-2 text-sm text-warning">
            {t('indexes.edit.warning', { name: editing.name })}
          </p>
        )}
        <fieldset className="flex flex-col gap-2" disabled={busy}>
          <legend className="mb-1 text-sm font-medium">{t('indexes.create.keys')}</legend>
          <datalist id={listId}>
            {fields.map((field) => (
              <option key={field} value={field} />
            ))}
          </datalist>
          {keys.map((row, index) => {
            const problem = keyProblem(index);
            return (
              <div key={row.id} className="flex items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <Input
                    aria-label={t('indexes.create.field', { number: String(index + 1) })}
                    list={listId}
                    value={row.field}
                    placeholder={t('indexes.create.fieldPlaceholder')}
                    aria-invalid={problem ? true : undefined}
                    onChange={(event) => setKey(row.id, { field: event.target.value })}
                  />
                  {problem && row.field !== '' && (
                    <p className="text-xs text-danger">{t(`indexes.problem.${problem.problem}`)}</p>
                  )}
                </div>
                <Select
                  aria-label={t('indexes.create.kind', { number: String(index + 1) })}
                  value={row.kind}
                  onChange={(event) => setKey(row.id, { kind: event.target.value as IndexKeyKind })}
                  className="w-40"
                >
                  {indexKeyKinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {t(`indexes.kind.${kind}`)}
                    </option>
                  ))}
                </Select>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('indexes.create.removeKey', { number: String(index + 1) })}
                  disabled={keys.length === 1}
                  onClick={() => {
                    edited();
                    setKeys((rows) => rows.filter((other) => other.id !== row.id));
                  }}
                >
                  ×
                </Button>
              </div>
            );
          })}
          <div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                edited();
                setKeys((rows) => [...rows, { id: nextId.current++, field: '', kind: '1' }]);
              }}
            >
              {t('indexes.create.addKey')}
            </Button>
          </div>
        </fieldset>

        <fieldset className="grid grid-cols-1 gap-3 md:grid-cols-2" disabled={busy}>
          <legend className="mb-1 text-sm font-medium">{t('indexes.create.options')}</legend>
          <Field
            label={t('indexes.create.name')}
            hint={t('indexes.create.nameHint', {
              name: defaultIndexName(spec.keys.filter(({ field }) => field !== '')) || '…',
            })}
          >
            {(control) => (
              <Input
                {...control}
                value={name}
                onChange={(event) => {
                  edited();
                  setName(event.target.value);
                }}
              />
            )}
          </Field>
          <div className="flex flex-col gap-2 pt-6">
            <Checkbox
              label={t('indexes.unique')}
              hint={t('indexes.create.uniqueHint')}
              checked={unique}
              onChange={(event) => {
                edited();
                setUnique(event.target.checked);
              }}
            />
            <Checkbox
              label={t('indexes.sparse')}
              hint={t('indexes.create.sparseHint')}
              checked={sparse}
              onChange={(event) => {
                edited();
                setSparse(event.target.checked);
              }}
            />
            <Checkbox
              label={t('indexes.hidden')}
              hint={t('indexes.create.hiddenHint')}
              checked={hidden}
              onChange={(event) => {
                edited();
                setHidden(event.target.checked);
              }}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Checkbox
              label={t('indexes.create.expires')}
              hint={t('indexes.create.expiresHint')}
              checked={expires}
              onChange={(event) => {
                edited();
                setExpires(event.target.checked);
              }}
            />
            {expires && (
              <Field label={t('indexes.create.ttlSeconds')}>
                {(control) => (
                  <Input
                    {...control}
                    inputMode="numeric"
                    value={ttl}
                    onChange={(event) => {
                      edited();
                      setTtl(event.target.value);
                    }}
                  />
                )}
              </Field>
            )}
          </div>
          <DocumentOption
            label={t('indexes.create.partial')}
            hint={t('indexes.create.partialHint')}
            value={partial}
            onChange={(value) => {
              edited();
              setPartial(value);
            }}
          />
        </fieldset>

        <details>
          <summary className="cursor-pointer text-sm font-medium">
            {t('indexes.create.more')}
          </summary>
          <fieldset className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-2" disabled={busy}>
            <DocumentOption
              label={t('indexes.create.collation')}
              hint={t('indexes.create.collationHint')}
              value={collation}
              onChange={(value) => {
                edited();
                setCollation(value);
              }}
            />
            <DocumentOption
              label={t('indexes.create.projection')}
              hint={t('indexes.create.projectionHint')}
              value={projection}
              onChange={(value) => {
                edited();
                setProjection(value);
              }}
            />
            <DocumentOption
              label={t('indexes.create.weights')}
              hint={t('indexes.create.weightsHint')}
              value={weights}
              onChange={(value) => {
                edited();
                setWeights(value);
              }}
            />
            <Field label={t('indexes.create.language')} hint={t('indexes.create.languageHint')}>
              {(control) => (
                <Input
                  {...control}
                  value={language}
                  onChange={(event) => {
                    edited();
                    setLanguage(event.target.value);
                  }}
                />
              )}
            </Field>
          </fieldset>
        </details>

        {otherProblems.length > 0 && (
          <ul className="flex flex-col gap-1 text-xs text-danger" data-testid="index-problems">
            {otherProblems.map((problem, index) => (
              <li key={index}>{t(`indexes.problem.${problem.problem}`)}</li>
            ))}
          </ul>
        )}
        {step.state === 'previewed' || step.state === 'running' ? (
          <PreviewFacts preview={step.preview} />
        ) : (
          <Statement text={statement} />
        )}
        {dropPreview && <PreviewFacts preview={dropPreview} />}
        {dropPreview && confirmName !== undefined && (
          <Field label={t('indexes.change.typeName', { name: confirmName })}>
            {(control) => (
              <Input
                {...control}
                autoComplete="off"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
              />
            )}
          </Field>
        )}
        {building && <BuildProgress build={building} />}
        <StepMessage step={step} />
        <EditStepMessage step={editStep} />
      </div>
    </Dialog>
  );
}

function DocumentOption({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      {(control) => (
        <Input
          {...control}
          className="font-mono"
          value={value}
          placeholder="{ }"
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

/**
 * Dropping, hiding, showing an index or changing its TTL. A TTL asks for the
 * seconds first; the others are previewed at once. A drop asks for the
 * index's name typed.
 */
export function IndexChangeDialog({
  tab,
  change: initial,
  onClose,
}: {
  tab: CollectionTab;
  /** For a TTL, `seconds` is the current value, or undefined for none. */
  change:
    | { kind: 'drop' | 'hide' | 'unhide'; name: string }
    | { kind: 'ttl'; name: string; seconds: number | undefined };
  onClose: (result: IndexRunResponse | null) => void;
}) {
  const flow = useIndexChange(tab, (result) => onClose(result));
  const { step } = flow;
  const [typed, setTyped] = useState('');
  const [seconds, setSeconds] = useState(
    initial.kind === 'ttl' && initial.seconds !== undefined ? String(initial.seconds) : '',
  );
  const started = useRef(false);
  useEffect(() => {
    if (initial.kind === 'ttl' || started.current) return;
    started.current = true;
    void flow.preview(initial);
  }, [flow, initial]);

  const ttlValue = Number(seconds);
  const ttlValid = seconds.trim() !== '' && Number.isInteger(ttlValue) && ttlValue >= 0;
  const preview = step.state === 'previewed' || step.state === 'running' ? step.preview : undefined;
  const byName = preview?.confirm.by === 'name' ? preview.confirm.name : undefined;
  const confirmed = byName === undefined || typed === byName;
  const destructive = initial.kind === 'drop';

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && step.state !== 'running') onClose(null);
      }}
      title={t(`indexes.change.${initial.kind}`, { name: initial.name })}
      footer={
        <div className="ml-auto flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={step.state === 'running'}
            onClick={() => onClose(null)}
          >
            {t('indexes.cancel')}
          </Button>
          {initial.kind === 'ttl' && !preview ? (
            <Button
              size="sm"
              disabled={!ttlValid || step.state === 'previewing'}
              onClick={() =>
                void flow.preview({ kind: 'ttl', name: initial.name, seconds: ttlValue })
              }
            >
              {t('indexes.review')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant={destructive ? 'danger' : 'primary'}
              disabled={step.state !== 'previewed' || !confirmed}
              onClick={() => void flow.run(byName === undefined ? undefined : typed)}
            >
              {t(`indexes.change.run.${initial.kind}`)}
            </Button>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {initial.kind === 'ttl' && (
          <Field label={t('indexes.create.ttlSeconds')} hint={t('indexes.change.ttlHint')}>
            {(control) => (
              <Input
                {...control}
                inputMode="numeric"
                value={seconds}
                disabled={step.state === 'running'}
                onChange={(event) => {
                  setSeconds(event.target.value);
                  if (step.state !== 'idle') flow.reset();
                }}
              />
            )}
          </Field>
        )}
        {preview && <PreviewFacts preview={preview} />}
        {byName !== undefined && (
          <Field label={t('indexes.change.typeName', { name: byName })}>
            {(control) => (
              <Input
                {...control}
                autoComplete="off"
                value={typed}
                disabled={step.state === 'running'}
                onChange={(event) => setTyped(event.target.value)}
              />
            )}
          </Field>
        )}
        <StepMessage step={step} />
      </div>
    </Dialog>
  );
}
