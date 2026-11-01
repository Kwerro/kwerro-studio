// SPDX-License-Identifier: GPL-3.0-or-later

import {
  completionSpot,
  pipelineCompletionSpot,
  stageCompletionSpot,
  type CompletionSpot,
  type StageCompletionSpot,
} from '@burrowly/core';
import type * as MonacoApi from 'monaco-editor/editor/editor.api';
import {
  completionItems,
  stageCompletionItems,
  stageOperatorItems,
  type CompletionItem,
  type CompletionItemKind,
} from './completion-items';
import type { CompletionSource } from './completion-registry';
import { completionSourceFor } from './completion-registry';

type Monaco = typeof MonacoApi;

/** Characters after which suggestions open by themselves (letters always do). */
const TRIGGERS = ['$', '.', '"', "'"];

/**
 * Registers autocomplete for the query language: field names from the
 * editor's source, operators, helpers, and in scripts the chain's methods.
 * Each editor's source is looked up by its model.
 */
export function registerQueryCompletions(monaco: Monaco, language: string): void {
  const kinds: Record<CompletionItemKind, MonacoApi.languages.CompletionItemKind> = {
    field: monaco.languages.CompletionItemKind.Field,
    operator: monaco.languages.CompletionItemKind.Operator,
    helper: monaco.languages.CompletionItemKind.Function,
    constant: monaco.languages.CompletionItemKind.Constant,
    method: monaco.languages.CompletionItemKind.Method,
    collection: monaco.languages.CompletionItemKind.Module,
    statement: monaco.languages.CompletionItemKind.Snippet,
    type: monaco.languages.CompletionItemKind.TypeParameter,
  };

  monaco.languages.registerCompletionItemProvider(language, {
    triggerCharacters: TRIGGERS,
    async provideCompletionItems(model, position) {
      const tabSource = completionSourceFor(model.uri.toString());
      if (!tabSource) return { suggestions: [] };
      const offset = model.getOffsetAt(position);
      const found = await spotAndItems(tabSource, model.getValue(), offset);
      if (!found) return { suggestions: [] };
      const { spot, items } = found;
      const start = model.getPositionAt(spot.from);
      // A replacement never spans lines; fall back to the word at the cursor.
      const word = model.getWordUntilPosition(position);
      const range =
        start.lineNumber === position.lineNumber
          ? new monaco.Range(
              position.lineNumber,
              start.column,
              position.lineNumber,
              position.column,
            )
          : new monaco.Range(
              position.lineNumber,
              word.startColumn,
              position.lineNumber,
              position.column,
            );
      const suggestions = items.map((item) => ({
        label: item.label,
        kind: kinds[item.kind],
        insertText: item.insertText,
        ...(item.snippet && {
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        }),
        ...(item.detail !== undefined && { detail: item.detail }),
        ...(item.documentation !== undefined && { documentation: item.documentation }),
        ...(item.preselect && { preselect: true }),
        ...(item.sortText !== undefined && { sortText: item.sortText }),
        // Match on the whole replaced text, so "$g" finds "$gt" and "address.c" finds paths.
        filterText: item.label,
        range,
      }));
      return { suggestions };
    },
  });
}

/** Where the cursor is in the text, and what to offer there; undefined for nothing. */
async function spotAndItems(
  tabSource: CompletionSource,
  text: string,
  offset: number,
): Promise<{ spot: { from: number }; items: CompletionItem[] } | undefined> {
  let source = tabSource;
  let spot: CompletionSpot | StageCompletionSpot;
  if (tabSource.kind === 'pipeline') {
    const found = pipelineCompletionSpot(text, offset);
    if (found.at === 'none') return undefined;
    if (found.at === 'stageOperator') return { spot: found, items: stageOperatorItems(found) };
    source = {
      ...tabSource,
      operator: found.operator,
      ...tabSource.fieldsAtStage?.(found.stage),
    };
    spot = found.spot;
  } else if (tabSource.kind === 'stage') {
    spot = stageCompletionSpot(text, offset, tabSource.operator ?? '');
  } else {
    spot = completionSpot(text, offset, tabSource.kind);
  }
  if (spot.at === 'none') return undefined;
  // A script's query on another collection completes that collection's fields.
  const other =
    tabSource.kind === 'script' &&
    (spot.at === 'key' || spot.at === 'value') &&
    spot.collection !== undefined &&
    spot.collection !== tabSource.collection
      ? spot.collection
      : undefined;
  if (other && tabSource.fieldsFor) {
    source = {
      ...tabSource,
      ...(await tabSource.fieldsFor(other).catch(() => ({ fields: [], sampled: 0 }))),
    };
  }
  const items =
    spot.at === 'fieldPath' || spot.at === 'expression'
      ? stageCompletionItems(spot, source)
      : completionItems(spot, source);
  return { spot, items };
}
