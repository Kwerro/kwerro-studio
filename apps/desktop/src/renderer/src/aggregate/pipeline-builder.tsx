// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useMemo, useState } from 'react';
import { schemaOfDocuments } from '@burrowly/core';
import type { SchemaField } from '@burrowly/shared';
import { Button, Checkbox } from '@burrowly/ui';
import { useBrowseUi, type CollectionTab } from '../browse/store';
import { t } from '../i18n';
import type { CompletionSource } from '../query/completion-registry';
import { useSchema } from '../query/schema-queries';
import {
  addStage,
  changeOperator,
  checkStage,
  moveStage,
  newStage,
  removeStage,
  stageInputFields,
  stagePreviews,
  updateStage,
  type TabPipeline,
} from './pipeline-state';
import { PREVIEW_DELAY_MS, useSettled, useStagePreviews } from './preview-queries';
import { StageCard } from './stage-card';

const NO_SOURCE: CompletionSource = {
  kind: 'stage',
  collection: '',
  fields: [],
  sampled: 0,
  collections: [],
};

/**
 * The aggregation pipeline of a collection tab, built stage by stage. Each
 * stage previews what the pipeline outputs up to it, once typing pauses;
 * previews that are no longer wanted are cancelled.
 */
export function PipelineBuilder({ tab }: { tab: CollectionTab }) {
  const updateTab = useBrowseUi((ui) => ui.updateTab);
  const { pipeline } = tab;
  const setPipeline = useCallback(
    (change: (pipeline: TabPipeline) => TabPipeline) =>
      updateTab(tab.id, (current) => ({ pipeline: change(current.pipeline) })),
    [tab.id, updateTab],
  );
  // The stage to focus once rendered: one just added, or after one was removed.
  const [focusId, setFocusId] = useState<string | null>(null);
  const clearFocus = useCallback(() => setFocusId(null), []);

  // The collection's fields, sampled when the pipeline is first shown.
  const schema = useSchema(tab, true);
  const collectionFields = useMemo(() => schema.data?.fields ?? [], [schema.data]);

  const { stages, sampleInput } = pipeline;
  const checks = useMemo(() => stages.map(checkStage), [stages]);
  const settled = useSettled(stages, PREVIEW_DELAY_MS);
  const previews = useMemo(() => stagePreviews(settled, settled.map(checkStage)), [settled]);
  const results = useStagePreviews(
    tab,
    previews.map((preview, index) =>
      preview.kind === 'run' && settled[index]?.previewOpen ? preview.pipeline : null,
    ),
    sampleInput,
  );

  const sources = useMemo(() => {
    const byPath = new Map(collectionFields.map((field) => [field.path, field]));
    const inputs = stageInputFields(
      stages,
      checks,
      collectionFields.map((field) => field.path),
    );
    return stages.map((stage, index): CompletionSource => {
      const known = inputs[index];
      const before = results[index - 1]?.data?.documents;
      let fields: SchemaField[];
      let sampled = schema.data?.sampled ?? 0;
      if (known) {
        fields = known.map((path) => byPath.get(path) ?? { path, count: 0, types: [] });
      } else {
        // The stages do not tell: use the fields of what the stage before output.
        fields = schemaOfDocuments(before ?? []);
        sampled = 0;
      }
      return {
        kind: 'stage',
        operator: stage.operator,
        collection: tab.collection,
        fields,
        sampled,
        collections: [],
      };
    });
  }, [stages, checks, collectionFields, results, schema.data, tab.collection]);

  const add = (index: number) => {
    const stage = newStage();
    setFocusId(stage.id);
    setPipeline((current) => addStage(current, index, stage));
  };
  const remove = (id: string, index: number) => {
    const neighbour = stages[index + 1] ?? stages[index - 1];
    setFocusId(neighbour?.id ?? null);
    setPipeline((current) => removeStage(current, id));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted">
          {stages.length === 0 ? t('aggregate.empty') : t('aggregate.intro')}
        </p>
        <Checkbox
          className="ml-auto"
          label={t('aggregate.sampleInput')}
          hint={t('aggregate.sampleInputHint')}
          checked={sampleInput}
          onChange={(event) => {
            const checked = event.target.checked;
            setPipeline((current) => ({ ...current, sampleInput: checked }));
          }}
        />
      </div>
      <ol className="flex flex-col gap-3" aria-label={t('aggregate.stages')}>
        {stages.map((stage, index) => (
          <li key={stage.id}>
            <StageCard
              stage={stage}
              index={index}
              count={stages.length}
              check={checks[index] ?? { ok: true, document: { type: 'document', fields: [] } }}
              // Previews follow the stages as they were when typing paused.
              preview={previews[settled.findIndex((item) => item.id === stage.id)]}
              result={results[settled.findIndex((item) => item.id === stage.id)]}
              completion={sources[index] ?? { ...NO_SOURCE, collection: tab.collection }}
              jsonMode={tab.jsonMode}
              focus={focusId === stage.id}
              onFocused={clearFocus}
              onOperatorChange={(operator) =>
                setPipeline((current) => changeOperator(current, stage.id, operator))
              }
              onBodyChange={(body) =>
                setPipeline((current) => updateStage(current, stage.id, { body }))
              }
              onEnabledChange={(enabled) =>
                setPipeline((current) => updateStage(current, stage.id, { enabled }))
              }
              onPreviewOpenChange={(previewOpen) =>
                setPipeline((current) => updateStage(current, stage.id, { previewOpen }))
              }
              onMove={(by) => setPipeline((current) => moveStage(current, stage.id, by))}
              onAddAfter={() => add(index)}
              onRemove={() => remove(stage.id, index)}
              onRun={() => undefined}
            />
          </li>
        ))}
      </ol>
      <div>
        <Button variant="secondary" onClick={() => add(stages.length - 1)}>
          {t('aggregate.addStage')}
        </Button>
      </div>
    </div>
  );
}
