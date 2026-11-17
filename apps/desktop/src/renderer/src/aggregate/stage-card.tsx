// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, type KeyboardEvent } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { stageOperators, type EJsonMode } from '@burrowly/core';
import { Button, Checkbox, Select, cn } from '@burrowly/ui';
import { JsonView } from '../browse/json-view';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t, type MessageKey } from '../i18n';
import type { CompletionSource } from '../query/completion-registry';
import { QueryEditor } from '../query/query-editor';
import { syntaxErrorText } from '../query/query-state';
import type { BuilderStage, StageCheck, StagePreview } from './pipeline-state';
import type { StagePreviewPage } from './preview-queries';

export interface StageCardProps {
  stage: BuilderStage;
  index: number;
  count: number;
  check: StageCheck;
  /** Undefined until typing pauses after the stage was added. */
  preview: StagePreview | undefined;
  result: UseQueryResult<StagePreviewPage> | undefined;
  completion: CompletionSource;
  jsonMode: EJsonMode;
  /** Move focus to this card's operator picker (after it was added or moved to). */
  focus: boolean;
  onFocused: () => void;
  onOperatorChange: (operator: string) => void;
  onBodyChange: (body: string) => void;
  onEnabledChange: (enabled: boolean) => void;
  onPreviewOpenChange: (open: boolean) => void;
  onMove: (by: -1 | 1) => void;
  onAddAfter: () => void;
  onRemove: () => void;
  onRun: () => void;
  /** Ctrl/Cmd+Shift+E in the stage's editor explains the whole pipeline. */
  onExplain: () => void;
}

const known = new Set<string>(stageOperators);

/**
 * One stage of the builder: its operator, its body in an editor, and a
 * preview of what the pipeline outputs up to here. Alt+↑ and Alt+↓ on the
 * stage's controls move it.
 */

/** Stages whose body is a number, a string or an array, not a document: no braces put in. */
const NOT_DOCUMENT_BODIES: ReadonlySet<string> = new Set([
  '$limit',
  '$skip',
  '$count',
  '$unwind',
  '$sortByCount',
  '$out',
  '$documents',
]);

export function StageCard({
  stage,
  index,
  count,
  check,
  preview,
  result,
  completion,
  jsonMode,
  focus,
  onFocused,
  onOperatorChange,
  onBodyChange,
  onEnabledChange,
  onPreviewOpenChange,
  onMove,
  onAddAfter,
  onRemove,
  onRun,
  onExplain,
}: StageCardProps) {
  const picker = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (!focus) return;
    picker.current?.focus();
    onFocused();
  }, [focus, onFocused]);

  const name = t('aggregate.stageName', { number: String(index + 1) });
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    onMove(event.key === 'ArrowUp' ? -1 : 1);
  };
  const problems = check.ok
    ? undefined
    : [{ error: check.error, message: syntaxErrorText(check.error, stage.body) }];
  const description = known.has(stage.operator)
    ? t(`aggregate.stage.${stage.operator}` as MessageKey)
    : t('aggregate.stage.unknown');

  return (
    <section
      aria-label={name}
      data-testid="pipeline-stage"
      className={cn(
        'flex flex-col gap-2 rounded-md border border-border bg-surface p-3',
        !stage.enabled && 'opacity-70',
      )}
    >
      <div className="flex flex-wrap items-center gap-2" onKeyDown={onKeyDown}>
        <span className="text-xs font-semibold text-muted tabular-nums">{index + 1}</span>
        <Select
          ref={picker}
          aria-label={t('aggregate.operator', { stage: name })}
          value={stage.operator}
          onChange={(event) => onOperatorChange(event.target.value)}
          className="w-44 font-mono"
        >
          {!known.has(stage.operator) && <option value={stage.operator}>{stage.operator}</option>}
          {stageOperators.map((operator) => (
            <option key={operator} value={operator}>
              {operator}
            </option>
          ))}
        </Select>
        <p className="min-w-0 flex-1 truncate text-xs text-muted" title={description}>
          {description}
        </p>
        <Checkbox
          label={t('aggregate.enabled')}
          checked={stage.enabled}
          onChange={(event) => onEnabledChange(event.target.checked)}
        />
        <Button
          size="sm"
          variant="ghost"
          aria-label={t('aggregate.moveUp', { stage: name })}
          title={t('aggregate.moveUpHint')}
          disabled={index === 0}
          onClick={() => onMove(-1)}
        >
          ↑
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t('aggregate.moveDown', { stage: name })}
          title={t('aggregate.moveDownHint')}
          disabled={index === count - 1}
          onClick={() => onMove(1)}
        >
          ↓
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t('aggregate.addAfter', { stage: name })}
          onClick={onAddAfter}
        >
          +
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t('aggregate.remove', { stage: name })}
          onClick={onRemove}
        >
          ×
        </Button>
      </div>
      <QueryEditor
        value={stage.body}
        onChange={onBodyChange}
        onRun={onRun}
        onExplain={onExplain}
        completion={completion}
        label={t('aggregate.body', { stage: name, operator: stage.operator })}
        placeholder={t('aggregate.bodyPlaceholder')}
        problems={problems}
        autoBraces={!NOT_DOCUMENT_BODIES.has(stage.operator)}
        minLines={2}
        maxLines={16}
      />
      <StagePreviewPanel
        scope="stage"
        open={stage.previewOpen}
        preview={preview}
        result={result}
        jsonMode={jsonMode}
        onOpenChange={onPreviewOpenChange}
      />
    </section>
  );
}

/**
 * What a preview shows: its status, then the documents. `scope` says what
 * it previews: one stage of the builder, or the whole pipeline in raw mode.
 * Without `onOpenChange` it is always open.
 */
export function StagePreviewPanel({
  scope,
  open,
  preview,
  result,
  jsonMode,
  onOpenChange,
}: {
  scope: 'stage' | 'pipeline';
  open: boolean;
  preview: StagePreview | undefined;
  result: UseQueryResult<StagePreviewPage> | undefined;
  jsonMode: EJsonMode;
  onOpenChange?: (open: boolean) => void;
}) {
  const status = previewStatus(scope, preview, result, open);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-h-7 items-center gap-2 text-xs">
        {onOpenChange && (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={open}
            onClick={() => onOpenChange(!open)}
          >
            {open ? t('aggregate.hidePreview') : t('aggregate.showPreview')}
          </Button>
        )}
        <p
          role="status"
          data-testid="stage-preview-status"
          className={cn('min-w-0 flex-1', status.error ? 'text-danger' : 'text-muted')}
        >
          {status.text}
        </p>
      </div>
      {open && preview?.kind === 'run' && result?.data && result.data.documents.length > 0 && (
        <div
          className={cn(
            'overflow-hidden rounded border border-control-border',
            scope === 'stage' ? 'h-56' : 'h-80',
          )}
          data-testid="stage-preview"
        >
          <JsonView documents={result.data.documents} firstNumber={1} mode={jsonMode} />
        </div>
      )}
    </div>
  );
}

function previewStatus(
  scope: 'stage' | 'pipeline',
  preview: StagePreview | undefined,
  result: UseQueryResult<StagePreviewPage> | undefined,
  open: boolean,
): { text: string; error?: boolean } {
  // aggregate.preview.* for a stage, aggregate.rawPreview.* for the whole pipeline.
  const message = (name: string) =>
    (scope === 'stage'
      ? `aggregate.preview.${name}`
      : `aggregate.rawPreview.${name}`) as MessageKey;
  if (!preview) return { text: open ? t('aggregate.preview.loading') : '' };
  switch (preview.kind) {
    case 'off':
      return { text: t('aggregate.preview.off') };
    case 'invalid':
      return { text: t(message('invalid')), error: true };
    case 'blocked':
      return { text: t('aggregate.preview.blocked') };
    case 'run': {
      if (!open) return { text: '' };
      const writes = preview.writes ? `${t(message('writes'))} ` : '';
      if (!result || result.isPending) return { text: writes + t('aggregate.preview.loading') };
      if (result.isError) return { text: errorMessage(result.error), error: true };
      const { documents, hasMore, truncatedBySize } = result.data;
      if (documents.length === 0) return { text: writes + t(message('none')) };
      if (documents.length === 1 && !hasMore) return { text: writes + t(message('one')) };
      const shown = formatCount(documents.length);
      const text = hasMore
        ? t(message(truncatedBySize ? 'firstLarge' : 'first'), { count: shown })
        : t(message('all'), { count: shown });
      return { text: writes + text };
    }
  }
}
