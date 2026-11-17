// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useMemo } from 'react';
import { parsePipeline } from '@burrowly/core';
import type { SchemaField } from '@burrowly/shared';
import { useBrowseUi, type CollectionTab } from '../browse/store';
import { t } from '../i18n';
import type { CompletionSource } from '../query/completion-registry';
import { QueryEditor } from '../query/query-editor';
import { syntaxErrorText } from '../query/query-state';
import { useSchema } from '../query/schema-queries';
import { rawPreview, stageInputFields } from './pipeline-state';
import { PREVIEW_DELAY_MS, useSettled, useStagePreviews } from './preview-queries';
import { StagePreviewPanel } from './stage-card';

/**
 * The pipeline as one text, with a preview of what the whole of it outputs
 * once typing pauses. Autocomplete knows which stage the cursor is in.
 */
export function RawPipeline({
  tab,
  onRun,
  onExplain,
}: {
  tab: CollectionTab;
  onRun: () => void;
  onExplain: () => void;
}) {
  const updateTab = useBrowseUi((ui) => ui.updateTab);
  const { raw, sampleInput } = tab.pipeline;
  const onChange = useCallback(
    (text: string) =>
      updateTab(tab.id, (current) => ({ pipeline: { ...current.pipeline, raw: text } })),
    [tab.id, updateTab],
  );

  const parsed = useMemo(() => parsePipeline(raw), [raw]);
  const problems = parsed.ok
    ? undefined
    : [{ error: parsed.error, message: syntaxErrorText(parsed.error, raw) }];

  const settled = useSettled(raw, PREVIEW_DELAY_MS);
  const preview = useMemo(() => rawPreview(settled), [settled]);
  const [result] = useStagePreviews(
    tab,
    [preview.kind === 'run' ? preview.pipeline : null],
    sampleInput,
  );

  const schema = useSchema(tab, true);
  // While the text does not parse, fields follow the stages as they last did.
  const settledParse = useMemo(() => parsePipeline(settled), [settled]);
  const known = parsed.ok ? parsed : settledParse;
  const completion = useMemo((): CompletionSource => {
    const fields = schema.data?.fields ?? [];
    const sampled = schema.data?.sampled ?? 0;
    const byPath = new Map(fields.map((field) => [field.path, field]));
    // Autocomplete counts the stages that are on, as they appear in the text.
    const stages = known.ok ? known.value.stages.filter((stage) => stage.enabled) : [];
    // One more input than stages: what a stage typed after the last would get.
    const end = { operator: '$match', body: '{}', enabled: true };
    const inputs = stageInputFields(
      [...stages, end],
      [
        ...stages.map(({ document }) => ({ ok: true as const, document })),
        { ok: true, document: { type: 'document', fields: [] } },
      ],
      fields.map((field) => field.path),
    );
    return {
      kind: 'pipeline',
      collection: tab.collection,
      fields,
      sampled,
      collections: [],
      fieldsAtStage: (stage) => {
        const paths = inputs[Math.min(stage, inputs.length - 1)];
        if (!paths) return { fields: [] as SchemaField[], sampled: 0 };
        return {
          fields: paths.map((path) => byPath.get(path) ?? { path, count: 0, types: [] }),
          sampled,
        };
      },
    };
  }, [known, schema.data, tab.collection]);

  return (
    <div className="flex flex-col gap-3">
      <QueryEditor
        search
        value={raw}
        onChange={onChange}
        onRun={onRun}
        onExplain={onExplain}
        completion={completion}
        label={t('aggregate.raw')}
        placeholder={t('aggregate.rawPlaceholder')}
        problems={problems}
        minLines={8}
        maxLines={30}
        lineNumbers
      />
      <StagePreviewPanel
        scope="pipeline"
        open
        preview={preview}
        result={result}
        jsonMode={tab.jsonMode}
      />
    </div>
  );
}
