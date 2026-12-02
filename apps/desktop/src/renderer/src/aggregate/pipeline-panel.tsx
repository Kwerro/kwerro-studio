// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { parseCanonical, scriptCollectionText, type BsonValue } from '@kwerro/core';
import type { ExplainVerbosity } from '@kwerro/shared';
import { Button, Checkbox, cn } from '@kwerro/ui';
import { browseKey } from '../browse/queries';
import { useBrowseUi, type CollectionTab } from '../browse/store';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';
import { ExplainButton } from '../query/explain-button';
import { ExplainView } from '../query/explain-view';
import { PipelineCodeDialog } from './code-dialog';
import { PipelineBuilder } from './pipeline-builder';
import { PipelineLibrary } from './pipeline-library';
import { PipelineResults } from './pipeline-results';
import {
  openPipeline,
  pipelineEditorModes,
  pipelineToSave,
  runnablePipeline,
  startRun,
  toBuilder,
  toRaw,
  type PipelineEditorMode,
} from './pipeline-state';
import { RawPipeline } from './raw-pipeline';
import { PipelineWriteDialog } from './write-dialog';

/** The pipeline's plan, shown in place of its results until it runs again. */
type Explained =
  | { state: 'running'; requestId: string }
  | { state: 'done'; plan: BsonValue; verbosity: ExplainVerbosity }
  | { state: 'failed'; message: string };

/**
 * The Aggregation section of a collection tab: its pipeline, built stage by
 * stage or written as raw text. Switching to the builder reads the text, and
 * is refused while it does not parse. Run shows what the whole pipeline
 * outputs below; a pipeline that writes runs only after a confirmation.
 */
export function PipelinePanel({ tab }: { tab: CollectionTab }) {
  const updateTab = useBrowseUi((ui) => ui.updateTab);
  const { pipeline } = tab;
  const { mode, stages, sampleInput } = pipeline;
  const [notice, setNotice] = useState<{ text: string; error: boolean } | undefined>();
  /** A pipeline that writes, being confirmed and run. */
  const [writing, setWriting] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const queryClient = useQueryClient();
  const [verbosity, setVerbosity] = useState<ExplainVerbosity>('executionStats');
  const [explained, setExplained] = useState<Explained | null>(null);
  // The explain still running when the section closes is stopped on the server.
  const running = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (running.current) void window.kwerro.browse.cancel({ requestId: running.current });
    },
    [],
  );

  const switchMode = (next: PipelineEditorMode) => {
    if (next === mode) return;
    if (next === 'raw') {
      setNotice(undefined);
      updateTab(tab.id, (current) => ({ pipeline: toRaw(current.pipeline) }));
      return;
    }
    const result = toBuilder(pipeline);
    if (!result.ok) {
      setNotice({ text: t('aggregate.cannotSwitch'), error: true });
      return;
    }
    const { otherComments } = result;
    setNotice(
      otherComments === 0
        ? undefined
        : {
            text:
              otherComments === 1
                ? t('aggregate.commentHidden')
                : t('aggregate.commentsHidden', { count: formatCount(otherComments) }),
            error: false,
          },
    );
    updateTab(tab.id, () => ({ pipeline: result.pipeline }));
  };

  /** Runs the whole pipeline as it is now, from its first page. */
  const run = () => {
    const runnable = runnablePipeline(tab.pipeline);
    if (!runnable.ok) {
      setNotice({
        text: t(mode === 'raw' ? 'aggregate.cannotRunRaw' : 'aggregate.cannotRun'),
        error: true,
      });
      return;
    }
    if (runnable.writes) {
      setNotice(undefined);
      setWriting(runnable.pipeline);
      return;
    }
    setNotice(undefined);
    stopExplain();
    updateTab(tab.id, (current) => ({ pipeline: startRun(current.pipeline, runnable.pipeline) }));
  };

  /**
   * Explains the whole pipeline as it is now, through Script mode's
   * `.explain(…)`: main reads it again and refuses a pipeline that writes,
   * so nothing is ever written. The plan shows where the results would.
   */
  const explain = async () => {
    const runnable = runnablePipeline(tab.pipeline);
    if (!runnable.ok) {
      setNotice({
        text: t(mode === 'raw' ? 'aggregate.cannotRunRaw' : 'aggregate.cannotRun'),
        error: true,
      });
      return;
    }
    if (runnable.writes) {
      setNotice({ text: t('explain.aggregateWrites'), error: true });
      return;
    }
    setNotice(undefined);
    stopExplain();
    const requestId = crypto.randomUUID();
    running.current = requestId;
    setExplained({ state: 'running', requestId });
    const statement = `${scriptCollectionText(tab.collection)}.aggregate(${runnable.pipeline})\n  .explain(${JSON.stringify(verbosity)})`;
    let next: Explained;
    try {
      const result = await window.kwerro.script.run({
        requestId,
        connectionId: tab.connectionId,
        database: tab.database,
        collection: tab.collection,
        statement,
      });
      next =
        result.kind === 'explain'
          ? { state: 'done', plan: parseCanonical(result.plan), verbosity: result.verbosity }
          : { state: 'failed', message: t('explain.noPlan') };
    } catch (error: unknown) {
      next = { state: 'failed', message: errorMessage(error) };
    }
    if (running.current !== requestId) return;
    running.current = null;
    setExplained(next);
  };

  /** Stops an explain still running, and puts the results back. */
  const stopExplain = () => {
    if (running.current) void window.kwerro.browse.cancel({ requestId: running.current });
    running.current = null;
    setExplained(null);
  };

  const intro =
    mode === 'raw'
      ? t('aggregate.rawIntro')
      : stages.length === 0
        ? t('aggregate.empty')
        : t('aggregate.intro');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label={t('aggregate.mode')}
            className="flex rounded-md border border-control-border"
          >
            {pipelineEditorModes.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={mode === option}
                onClick={() => switchMode(option)}
                className={cn(
                  'px-2 py-0.5 text-xs first:rounded-l-md last:rounded-r-md focus-visible:outline-2 focus-visible:outline-focus',
                  mode === option ? 'bg-hover font-semibold' : 'text-muted hover:text-text',
                )}
              >
                {t(`aggregate.mode.${option}`)}
              </button>
            ))}
          </div>
          {/* Pushes the controls after it to the right; the intro has a line of its own below. */}
          <div className="flex-1" />
          <Checkbox
            label={t('aggregate.sampleInput')}
            hint={t('aggregate.sampleInputHint')}
            checked={sampleInput}
            onChange={(event) => {
              const checked = event.target.checked;
              updateTab(tab.id, (current) => ({
                pipeline: { ...current.pipeline, sampleInput: checked },
              }));
            }}
          />
          <PipelineLibrary
            target={{
              connectionId: tab.connectionId,
              database: tab.database,
              collection: tab.collection,
            }}
            toSave={() => pipelineToSave(tab.pipeline)}
            onOpen={(text) => {
              setNotice(undefined);
              updateTab(tab.id, (current) => ({ pipeline: openPipeline(current.pipeline, text) }));
            }}
            onNotice={(text) => setNotice(text === null ? undefined : { text, error: false })}
          />
          <Button
            size="sm"
            variant="secondary"
            title={t('aggregate.exportCodeHint')}
            onClick={() => setExporting(true)}
          >
            {t('aggregate.exportCode')}
          </Button>
          <ExplainButton
            verbosity={verbosity}
            onVerbosityChange={setVerbosity}
            onExplain={() => void explain()}
          />
          <Button size="sm" title={t('aggregate.runHint')} onClick={run}>
            {t('aggregate.run')}
          </Button>
        </div>
        <p className="text-sm text-muted">{intro}</p>
        {notice && (
          <p
            role={notice.error ? 'alert' : 'status'}
            className={cn('text-xs', notice.error ? 'text-danger' : 'text-muted')}
          >
            {notice.text}
          </p>
        )}
        {mode === 'raw' ? (
          <RawPipeline tab={tab} onRun={run} onExplain={() => void explain()} />
        ) : (
          <PipelineBuilder tab={tab} onRun={run} onExplain={() => void explain()} />
        )}
      </div>
      {explained ? (
        <section
          aria-label={t('explain.aggregateTitle')}
          className="flex min-h-0 flex-1 flex-col border-t border-border"
        >
          <div className="flex shrink-0 items-center gap-2 px-4 py-1 text-xs">
            <span className="font-semibold">{t('explain.aggregateTitle')}</span>
            {explained.state === 'running' && (
              <span role="status" className="text-muted">
                {t('script.running')}
              </span>
            )}
            <Button size="sm" variant="ghost" className="ml-auto" onClick={stopExplain}>
              {explained.state === 'running' ? t('aggregate.stop') : t('explain.close')}
            </Button>
          </div>
          {explained.state === 'failed' && (
            <p role="alert" className="px-4 py-2 text-xs text-danger">
              {explained.message}
            </p>
          )}
          {explained.state === 'done' && (
            <div className="min-h-0 flex-1">
              <ExplainView plan={explained.plan} verbosity={explained.verbosity} />
            </div>
          )}
        </section>
      ) : (
        <PipelineResults tab={tab} />
      )}
      {exporting && <PipelineCodeDialog tab={tab} onClose={() => setExporting(false)} />}
      {writing !== null && (
        <PipelineWriteDialog
          tab={tab}
          pipeline={writing}
          onClose={(changed) => {
            setWriting(null);
            // The target may be any collection of the connection, or a new one.
            if (changed)
              void queryClient.invalidateQueries({ queryKey: browseKey(tab.connectionId) });
          }}
        />
      )}
    </div>
  );
}
