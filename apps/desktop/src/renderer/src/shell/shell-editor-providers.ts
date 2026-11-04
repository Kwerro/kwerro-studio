// SPDX-License-Identifier: GPL-3.0-or-later

import type * as MonacoApi from 'monaco-editor/editor/editor.api';
import { operatorDoc } from '../query/completion-items';
import {
  callAt,
  completionContext,
  completions,
  hoverAt,
  type ShellCompletion,
} from './shell-editor-help';

type Monaco = typeof MonacoApi;

/*
 * Completion, hover and argument hints for the shell input, from the help
 * tables of the shell itself (shell-editor-help.ts). Each input registers
 * its model with the shell it belongs to; collection names come from main
 * (`shell:complete`) and global names from the shell (`shell:globals`, which
 * runs nothing).
 */

export interface ShellEditorSource {
  /** Main's id for the shell, once it has started. */
  shellId: () => string | null;
  /** The shell's database, which `db` names. */
  database: () => string;
}

const sources = new Map<string, ShellEditorSource>();

/** Ties an input's model to its shell; returns how to undo it. */
export function registerShellModel(uri: string, source: ShellEditorSource): () => void {
  sources.set(uri, source);
  return () => sources.delete(uri);
}

/** Collection names, kept briefly so typing does not ask main at every dot. */
const COLLECTIONS_KEPT_MS = 10_000;
const collectionCache = new Map<string, { at: number; names: Promise<string[]> }>();

function collectionsOf(shellId: string, database: string): Promise<string[]> {
  const key = `${shellId}/${database}`;
  const kept = collectionCache.get(key);
  if (kept && Date.now() - kept.at < COLLECTIONS_KEPT_MS) return kept.names;
  const names = window.burrowly.shell
    .complete({ shellId, database })
    .then(({ collections }) => collections)
    .catch(() => []);
  collectionCache.set(key, { at: Date.now(), names });
  return names;
}

function globalsOf(shellId: string): Promise<string[]> {
  return window.burrowly.shell
    .globals({ shellId })
    .then(({ names }) => names)
    .catch(() => []);
}

const markdown = (usage: string, summary: string) => [
  { value: `\`${usage}\`` },
  { value: summary },
];

export function registerShellEditorHelp(monaco: Monaco, language: string): void {
  const kinds: Record<ShellCompletion['kind'], MonacoApi.languages.CompletionItemKind> = {
    method: monaco.languages.CompletionItemKind.Method,
    collection: monaco.languages.CompletionItemKind.Module,
    global: monaco.languages.CompletionItemKind.Variable,
    word: monaco.languages.CompletionItemKind.Keyword,
  };

  monaco.languages.registerCompletionItemProvider(language, {
    triggerCharacters: ['.'],
    async provideCompletionItems(model, position) {
      const source = sources.get(model.uri.toString());
      const shellId = source?.shellId();
      if (!source || !shellId) return { suggestions: [] };
      const database = source.database();
      const context = completionContext(model.getValue(), model.getOffsetAt(position), database);
      if (context.at === 'none') return { suggestions: [] };
      const [collections, globals] = await Promise.all([
        context.at === 'member' && context.receiver.topic === 'database'
          ? collectionsOf(shellId, context.receiver.database ?? database)
          : Promise.resolve([]),
        context.at === 'global' ? globalsOf(shellId) : Promise.resolve([]),
      ]);
      const start = model.getPositionAt(context.from);
      const range = new monaco.Range(
        position.lineNumber,
        start.lineNumber === position.lineNumber ? start.column : position.column,
        position.lineNumber,
        position.column,
      );
      return {
        suggestions: completions(context, { collections, globals }).map((item, index) => ({
          label: item.label,
          kind: kinds[item.kind],
          insertText: item.insertText,
          ...(item.detail !== undefined && { detail: item.detail }),
          ...(item.documentation !== undefined && { documentation: item.documentation }),
          // Collections first after `db.`, then methods, in table order.
          sortText: String(index).padStart(5, '0'),
          range,
        })),
      };
    },
  });

  monaco.languages.registerHoverProvider(language, {
    provideHover(model, position) {
      const source = sources.get(model.uri.toString());
      if (!source) return null;
      const text = model.getValue();
      const offset = model.getOffsetAt(position);
      // A query operator, as Script mode explains it.
      const word = model.getWordAtPosition(position);
      if (word) {
        const start = model.getOffsetAt({
          lineNumber: position.lineNumber,
          column: word.startColumn,
        });
        const operator = text[start - 1] === '$' ? `$${word.word}` : undefined;
        const doc = operator ? operatorDoc(operator) : undefined;
        if (operator && doc) {
          return {
            range: new monaco.Range(
              position.lineNumber,
              word.startColumn - 1,
              position.lineNumber,
              word.endColumn,
            ),
            contents: [{ value: `\`${operator}\`` }, { value: doc }],
          };
        }
      }
      const found = hoverAt(text, offset, source.database());
      if (!found) return null;
      const from = model.getPositionAt(found.from);
      const to = model.getPositionAt(found.to);
      return {
        range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column),
        contents: markdown(found.entry.usage, found.entry.summary),
      };
    },
  });

  monaco.languages.registerSignatureHelpProvider(language, {
    signatureHelpTriggerCharacters: ['(', ','],
    signatureHelpRetriggerCharacters: [','],
    provideSignatureHelp(model, position) {
      const source = sources.get(model.uri.toString());
      if (!source) return null;
      const call = callAt(model.getValue(), model.getOffsetAt(position), source.database());
      if (!call) return null;
      return {
        value: {
          signatures: [
            {
              label: call.entry.usage,
              documentation: call.entry.summary,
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
