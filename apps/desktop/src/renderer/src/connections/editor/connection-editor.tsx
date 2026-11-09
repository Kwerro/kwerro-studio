// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  connectionColors,
  type SecretStorageStatus,
  type TestConnectionResult,
} from '@burrowly/shared';
import {
  Button,
  Checkbox,
  cn,
  Dialog,
  Field,
  Input,
  RadioGroup,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@burrowly/ui';
import { errorMessage } from '../../error-message';
import { t, type MessageKey } from '../../i18n';
import { colorSwatches } from '../colors';
import { errorMessageKeys } from '../connection-text';
import {
  applyUri,
  saveRequest,
  stateToUri,
  tabOf,
  testRequest,
  toDraft,
  type EditorState,
  type EditorTab,
  type FieldErrors,
} from '../editor-model';
import { useSaveConnection } from '../queries';
import { useConnectionsUi } from '../store';
import { AdvancedSection } from './advanced-section';
import { AuthSection } from './auth-section';
import { errorText } from './error-text';
import type { SectionProps } from './fields';
import { GeneralSection } from './general-section';
import { SshSection } from './ssh-section';
import { TlsSection } from './tls-section';

type TestPhase =
  | { phase: 'idle' }
  | { phase: 'running'; testId: string }
  | { phase: 'done'; result: TestConnectionResult }
  | { phase: 'failed'; message: string };

const tabs: { value: EditorTab; label: MessageKey }[] = [
  { value: 'general', label: 'editor.tab.general' },
  { value: 'auth', label: 'editor.tab.auth' },
  { value: 'tls', label: 'editor.tab.tls' },
  { value: 'ssh', label: 'editor.tab.ssh' },
  { value: 'advanced', label: 'editor.tab.advanced' },
];

export interface ConnectionEditorProps {
  initial: EditorState;
  isNew: boolean;
  folders: string[];
  secretStorage: SecretStorageStatus;
  onClose: () => void;
}

export function ConnectionEditor({
  initial,
  isNew,
  folders,
  secretStorage,
  onClose,
}: ConnectionEditorProps) {
  const [state, setState] = useState(initial);
  // Errors show once the user tries to save or test, then update as they fix things.
  const [submitted, setSubmitted] = useState(false);
  const [tab, setTab] = useState<EditorTab>('general');
  const [uriText, setUriText] = useState(() => stateToUri(initial));
  const [uriError, setUriError] = useState<MessageKey | null>(null);
  const [test, setTest] = useState<TestPhase>({ phase: 'idle' });
  const [saveError, setSaveError] = useState<string | null>(null);
  const save = useSaveConnection();
  const select = useConnectionsUi((ui) => ui.select);
  const folderListId = useId();

  const errors = useMemo<FieldErrors>(() => {
    if (!submitted) return {};
    const result = toDraft(state);
    return result.ok ? {} : result.errors;
  }, [state, submitted]);

  // A test still running when the dialog closes is cancelled.
  const runningTest = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (runningTest.current) {
        void window.burrowly.connections.cancelTest({ testId: runningTest.current });
      }
    },
    [],
  );

  const sectionProps: SectionProps = { state, setState, errors, secretStorage };

  const setMode = (mode: EditorState['editorMode']) => {
    if (mode === 'uri') {
      setUriText(stateToUri(state));
      setUriError(null);
    }
    setState((s) => ({ ...s, editorMode: mode }));
  };

  const onUriChange = (text: string) => {
    setUriText(text);
    const result = applyUri(state, text);
    if (result.ok) {
      setState(result.state);
      setUriError(null);
    } else {
      setUriError(result.error);
    }
  };

  /** Validates, pointing the user at the first problem; returns the draft when valid. */
  const validate = () => {
    if (state.editorMode === 'uri' && uriError) return null;
    const result = toDraft(state);
    setSubmitted(true);
    if (result.ok) return result.draft;
    const first = Object.keys(result.errors)[0];
    const firstTab = first === undefined ? undefined : tabOf(first);
    if (firstTab) {
      setTab(firstTab);
      if (state.editorMode === 'uri') setState((s) => ({ ...s, editorMode: 'form' }));
    }
    return null;
  };

  const runTest = async () => {
    const draft = validate();
    if (!draft) return;
    const testId = crypto.randomUUID();
    runningTest.current = testId;
    setTest({ phase: 'running', testId });
    try {
      const result = await window.burrowly.connections.test(testRequest(state, draft, testId));
      const seen = result.ok ? result.sshHostKeyFingerprint : undefined;
      if (seen && draft.ssh && !draft.ssh.hostKeyFingerprint) {
        // Trust on first use, from the test: pinned when saved, unless the host changed meanwhile.
        setState((s) =>
          s.ssh.enabled && s.ssh.host.trim() === draft.ssh?.host && !s.ssh.hostKeyFingerprint
            ? { ...s, ssh: { ...s.ssh, hostKeyFingerprint: seen } }
            : s,
        );
      }
      setTest({ phase: 'done', result });
    } catch (error: unknown) {
      setTest({ phase: 'failed', message: errorMessage(error) });
    } finally {
      runningTest.current = null;
    }
  };

  const cancelTest = () => {
    if (test.phase === 'running') {
      void window.burrowly.connections.cancelTest({ testId: test.testId });
    }
  };

  const submit = async () => {
    setSaveError(null);
    const draft = validate();
    if (!draft) return;
    try {
      const stored = await save.mutateAsync(
        saveRequest(state, draft, { saveSecrets: secretStorage !== 'unavailable' }),
      );
      select(stored.profile.id);
      onClose();
    } catch (error: unknown) {
      setSaveError(errorMessage(error));
    }
  };

  const hasErrors = Object.keys(errors).length > 0;
  const tabErrors = new Set(Object.keys(errors).map(tabOf));

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={isNew ? t('editor.titleNew') : t('editor.titleEdit')}
      size="lg"
      className="h-[88vh]"
      footer={
        <>
          <div className="min-w-0 flex-1 text-sm" aria-live="polite" data-testid="editor-status">
            {saveError ? (
              <p className="text-danger">{t('editor.saveFailed', { message: saveError })}</p>
            ) : hasErrors ? (
              <p className="text-danger">{t('editor.errorSummary')}</p>
            ) : (
              <TestOutcome test={test} />
            )}
          </div>
          {test.phase === 'running' ? (
            <Button variant="secondary" onClick={cancelTest}>
              {t('editor.cancelTest')}
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => void runTest()}>
              {t('editor.test')}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            {t('editor.cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={save.isPending}>
            {save.isPending ? t('editor.saving') : t('editor.save')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="grid grid-cols-2 gap-4">
          <Field label={t('editor.name')} error={errorText(errors, 'name')}>
            {(control) => (
              <Input
                {...control}
                autoFocus
                placeholder={t('editor.namePlaceholder')}
                value={state.name}
                onChange={(event) => setState((s) => ({ ...s, name: event.target.value }))}
              />
            )}
          </Field>
          <Field label={t('editor.folder')} hint={t('editor.folderHint')}>
            {(control) => (
              <>
                <Input
                  {...control}
                  list={folderListId}
                  value={state.folder}
                  onChange={(event) => setState((s) => ({ ...s, folder: event.target.value }))}
                />
                <datalist id={folderListId}>
                  {folders.map((folder) => (
                    <option key={folder} value={folder} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <ColorPicker
            value={state.color}
            onChange={(color) => setState((s) => ({ ...s, color }))}
          />
          <Checkbox
            className="max-w-xs"
            label={t('editor.readOnly')}
            hint={t('editor.readOnlyHint')}
            checked={state.readOnly}
            onChange={(event) => setState((s) => ({ ...s, readOnly: event.target.checked }))}
          />
          <Checkbox
            className="max-w-xs"
            label={t('editor.rememberHistory')}
            hint={t('editor.rememberHistoryHint')}
            checked={state.rememberHistory}
            onChange={(event) => setState((s) => ({ ...s, rememberHistory: event.target.checked }))}
          />
        </div>

        <RadioGroup
          legend={t('editor.modeLegend')}
          value={state.editorMode}
          options={[
            { value: 'form', label: t('editor.mode.form') },
            { value: 'uri', label: t('editor.mode.uri') },
          ]}
          onChange={setMode}
        />

        {state.editorMode === 'uri' ? (
          <div className="flex flex-col gap-2">
            <Field
              label={t('uri.label')}
              hint={t('uri.hint')}
              error={uriError ? t(uriError) : undefined}
            >
              {(control) => (
                <Textarea
                  {...control}
                  rows={4}
                  spellCheck={false}
                  autoComplete="off"
                  value={uriText}
                  onChange={(event) => onUriChange(event.target.value)}
                />
              )}
            </Field>
            <p className="text-xs text-muted">{t('uri.sshNote')}</p>
            {(state.auth.mechanism === 'MONGODB-AWS' || state.auth.mechanism === 'GSSAPI') && (
              <p className="text-xs text-muted">{t('uri.authNote')}</p>
            )}
          </div>
        ) : (
          <Tabs value={tab} onValueChange={(value) => setTab(value as EditorTab)}>
            <TabsList aria-label={t('editor.sections')}>
              {tabs.map(({ value, label }) => (
                <TabsTrigger key={value} value={value}>
                  {t(label)}
                  {tabErrors.has(value) && (
                    <>
                      <span aria-hidden className="size-1.5 rounded-full bg-danger" />
                      <span className="sr-only">{t('editor.tabHasErrors')}</span>
                    </>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="general">
              <GeneralSection {...sectionProps} />
            </TabsContent>
            <TabsContent value="auth">
              <AuthSection {...sectionProps} />
            </TabsContent>
            <TabsContent value="tls">
              <TlsSection {...sectionProps} />
            </TabsContent>
            <TabsContent value="ssh">
              <SshSection {...sectionProps} />
            </TabsContent>
            <TabsContent value="advanced">
              <AdvancedSection {...sectionProps} />
            </TabsContent>
          </Tabs>
        )}
        {/* Lets Enter in a text field save the form. */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function TestOutcome({ test }: { test: TestPhase }): ReactNode {
  switch (test.phase) {
    case 'idle':
      return null;
    case 'running':
      return <p className="text-muted">{t('editor.testing')}</p>;
    case 'failed':
      return <p className="text-danger">{t('error.generic', { message: test.message })}</p>;
    case 'done': {
      const { result } = test;
      if (result.ok) {
        return (
          <p className="text-success">
            {t('editor.testOk', {
              version: result.server.version,
              topology: t(`topology.${result.server.topology}`),
              ms: String(result.latencyMs),
            })}
          </p>
        );
      }
      const { title, hint } = errorMessageKeys(result.error);
      if (result.error.code === 'CANCELLED') return <p className="text-muted">{t(title)}</p>;
      return (
        <div className="text-danger">
          <p className="font-medium">{t('editor.testFailed', { title: t(title) })}</p>
          <p className="truncate text-xs" title={result.error.detail}>
            {t(hint)}
          </p>
        </div>
      );
    }
  }
}

function ColorPicker({
  value,
  onChange,
}: {
  value: EditorState['color'];
  onChange: (color: EditorState['color']) => void;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">{t('editor.color')}</legend>
      <div className="flex gap-1.5">
        {connectionColors.map((color) => (
          <label
            key={color}
            title={t(`color.${color}`)}
            className={cn(
              'grid size-7 cursor-pointer place-items-center rounded-full border-2',
              'has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-focus',
              color === value ? 'border-text' : 'border-transparent',
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              value={color}
              checked={color === value}
              onChange={() => onChange(color)}
            />
            <span className="sr-only">{t(`color.${color}`)}</span>
            <span aria-hidden className={cn('size-4 rounded-full', colorSwatches[color])} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}
