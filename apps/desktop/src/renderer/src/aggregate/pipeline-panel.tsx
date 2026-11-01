// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Checkbox, cn } from '@burrowly/ui';
import { browseKey } from '../browse/queries';
import { useBrowseUi, type CollectionTab } from '../browse/store';
import { formatCount } from '../format';
import { t } from '../i18n';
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
    updateTab(tab.id, (current) => ({ pipeline: startRun(current.pipeline, runnable.pipeline) }));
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
            className="flex rounded-md border border-border"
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
          <p className="min-w-0 flex-1 text-sm text-muted">{intro}</p>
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
          <Button size="sm" title={t('aggregate.runHint')} onClick={run}>
            {t('aggregate.run')}
          </Button>
        </div>
        {notice && (
          <p
            role={notice.error ? 'alert' : 'status'}
            className={cn('text-xs', notice.error ? 'text-danger' : 'text-muted')}
          >
            {notice.text}
          </p>
        )}
        {mode === 'raw' ? (
          <RawPipeline tab={tab} onRun={run} />
        ) : (
          <PipelineBuilder tab={tab} onRun={run} />
        )}
      </div>
      <PipelineResults tab={tab} />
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
