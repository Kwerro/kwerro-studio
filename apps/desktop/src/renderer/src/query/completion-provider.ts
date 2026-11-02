// SPDX-License-Identifier: GPL-3.0-or-later

import {
  completionSpot,
  hoverTarget,
  pipelineCompletionSpot,
  scriptCallAt,
  shiftSpot,
  stageCompletionSpot,
  type CompletionSpot,
  type PipelineCompletionSpot,
  type StageCompletionSpot,
} from '@burrowly/core';
import type * as MonacoApi from 'monaco-editor/editor/editor.api';
import { t } from '../i18n';
import {
  completionItems,
  kindText,
  methodHelp,
  operatorDoc,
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
    property: monaco.languages.CompletionItemKind.Property,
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

/** The spot in a pipeline's text that starts at `start` (0 for a whole pipeline editor). */
function pipelineSpot(text: string, offset: number, start: number): PipelineCompletionSpot {
  const found = pipelineCompletionSpot(text.slice(start), offset - start);
  if (found.at === 'stageOperator') return shiftSpot(found, start);
  if (found.at === 'inStage') return { ...found, spot: shiftSpot(found.spot, start) };
  return found;
}

/**
 * Registers hover help: what a script method, an option or a query operator
 * does, from the same table and texts as completion.
 */
export function registerQueryHover(monaco: Monaco, language: string): void {
  monaco.languages.registerHoverProvider(language, {
    provideHover(model, position) {
      const source = completionSourceFor(model.uri.toString());
      if (!source || source.kind === 'stage' || source.kind === 'pipeline') return null;
      const target = hoverTarget(model.getValue(), model.getOffsetAt(position), source.kind);
      if (!target) return null;
      let contents: string[];
      if (target.at === 'operation') {
        const { signature, doc } = methodHelp({ scope: 'operation', name: target.operation });
        contents = [`\`${signature}\``, doc];
      } else if (target.at === 'chain') {
        const { signature, doc } = methodHelp({ scope: 'chain', name: target.method });
        contents = [`\`.${signature}\``, doc];
      } else if (target.at === 'option') {
        contents = [`\`${target.name}\``, t('completion.option', { kind: kindText(target.kind) })];
      } else {
        const doc = operatorDoc(target.name);
        if (!doc) return null;
        contents = [`\`${target.name}\``, doc];
      }
      const start = model.getPositionAt(target.from);
      const end = model.getPositionAt(target.to);
      return {
        range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
        contents: contents.map((value) => ({ value })),
      };
    },
  });
}

/**
 * Registers argument hints for script methods: the signature, with the
 * argument at the cursor marked, as `(` and `,` are typed.
 */
export function registerScriptSignatures(monaco: Monaco, language: string): void {
  monaco.languages.registerSignatureHelpProvider(language, {
    signatureHelpTriggerCharacters: ['(', ','],
    signatureHelpRetriggerCharacters: [','],
    provideSignatureHelp(model, position) {
      if (completionSourceFor(model.uri.toString())?.kind !== 'script') return null;
      const call = scriptCallAt(model.getValue(), model.getOffsetAt(position));
      if (!call) return null;
      return {
        value: {
          signatures: [
            {
              label: call.signature,
              documentation: methodHelp(call.method).doc,
              parameters: call.parameters.map((label) => ({ label })),
            },
          ],
          activeSignature: 0,
          activeParameter: Math.min(call.argument, Math.max(call.parameters.length - 1, 0)),
        },
        dispose: () => undefined,
      };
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
  let spot: CompletionSpot | StageCompletionSpot = { at: 'none' };
  /** The collection the statement at the cursor names, in a script. */
  let named: string | undefined;
  if (tabSource.kind === 'stage') {
    spot = stageCompletionSpot(text, offset, tabSource.operator ?? '');
  } else {
    // A whole pipeline's text, or the pipeline argument of a script's aggregate or watch.
    let found: PipelineCompletionSpot | undefined;
    if (tabSource.kind === 'pipeline') {
      found = pipelineSpot(text, offset, 0);
    } else {
      const scriptSpot = completionSpot(text, offset, tabSource.kind);
      if (scriptSpot.at === 'pipeline') {
        found = pipelineSpot(text, offset, scriptSpot.start);
        named = scriptSpot.collection;
      } else {
        spot = scriptSpot;
        if ('collection' in scriptSpot) named = scriptSpot.collection;
      }
    }
    if (found) {
      if (found.at === 'none') return undefined;
      if (found.at === 'stageOperator') return { spot: found, items: stageOperatorItems(found) };
      source = {
        ...tabSource,
        operator: found.operator,
        ...tabSource.fieldsAtStage?.(found.stage),
      };
      spot = found.spot;
    }
  }
  if (spot.at === 'none' || spot.at === 'pipeline') return undefined;
  // A script's statement on another collection completes that collection's fields.
  const other =
    tabSource.kind === 'script' && named !== undefined && named !== tabSource.collection
      ? named
      : undefined;
  if (other && tabSource.fieldsFor) {
    source = {
      ...source,
      ...(await tabSource.fieldsFor(other).catch(() => ({ fields: [], sampled: 0 }))),
    };
  }
  const items =
    spot.at === 'fieldPath' || spot.at === 'expression'
      ? stageCompletionItems(spot, source)
      : completionItems(spot, source);
  return { spot, items };
}
