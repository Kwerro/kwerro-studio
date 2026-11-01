// SPDX-License-Identifier: GPL-3.0-or-later

import { parsePipeline } from '@burrowly/core';
import type { CollectionRef } from '@burrowly/shared';
import { formatCount } from '../format';
import { t } from '../i18n';
import { Library, type LibraryKind } from '../library/library';

/** A pipeline in a list: its stage operators in order, those that are off struck through. */
function PipelineLine({ text }: { text: string; collection: string }) {
  const parsed = parsePipeline(text);
  const oneLine = text.replace(/\s+/g, ' ').trim();
  if (!parsed.ok) {
    return (
      <span className="truncate font-mono text-xs" title={text}>
        {oneLine}
      </span>
    );
  }
  const { stages } = parsed.value;
  return (
    <span className="flex min-w-0 items-center gap-2" title={text}>
      <span className="shrink-0 rounded border border-border px-1 text-[10px] text-muted">
        {stages.length === 1
          ? t('aggregate.library.oneStage')
          : t('aggregate.library.stages', { count: formatCount(stages.length) })}
      </span>
      <span className="truncate font-mono text-xs">
        {stages.map((stage, index) => (
          <span key={index} className={stage.enabled ? undefined : 'text-muted line-through'}>
            {index > 0 && ' → '}
            {stage.operator}
          </span>
        ))}
      </span>
    </span>
  );
}

const PIPELINES: LibraryKind<string> = {
  cacheKey: 'pipelines',
  historyList: async (ref) =>
    (await window.burrowly.aggregate.historyList(ref)).entries.map(({ id, ranAt, pipeline }) => ({
      id,
      ranAt,
      text: pipeline,
    })),
  historyDelete: (request) => window.burrowly.aggregate.historyDelete(request),
  savedList: async (ref) =>
    (await window.burrowly.aggregate.savedList(ref)).pipelines.map(({ id, name, pipeline }) => ({
      id,
      name,
      text: pipeline,
    })),
  savedSave: (request, pipeline) => window.burrowly.aggregate.savedSave({ ...request, pipeline }),
  savedDelete: (id) => window.burrowly.aggregate.savedDelete({ id }),
  Line: PipelineLine,
  fullText: (text) => text,
  strings: {
    historyOf: 'aggregate.library.historyOf',
    historyEmpty: 'aggregate.library.historyEmpty',
    savedFor: 'aggregate.library.savedFor',
    savedEmpty: 'aggregate.library.savedEmpty',
    deleteSaved: 'aggregate.library.deleteSaved',
    saveTitle: 'aggregate.library.saveTitle',
    replaces: 'aggregate.library.replaces',
    nothingToSave: 'aggregate.library.nothingToSave',
  },
};

/** History, Saved and Save for a collection's pipelines. */
export function PipelineLibrary(props: {
  target: CollectionRef;
  toSave: () => string | null;
  onOpen: (pipeline: string) => void;
  onNotice: (notice: string | null) => void;
}) {
  return <Library kind={PIPELINES} {...props} />;
}
