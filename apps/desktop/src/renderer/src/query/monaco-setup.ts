// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * Monaco, bundled with the app and loaded on demand (see `loadMonaco`). Only
 * the editor core and the features the query editors use are imported: no
 * language services and no workers beyond the editor's own, which Vite emits
 * as a file of ours, so the CSP's `worker-src 'self'` covers it. Nothing is
 * fetched from a CDN.
 */

import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/features/bracketMatching/register';
import 'monaco-editor/features/clipboard/register';
import 'monaco-editor/features/comment/register';
import 'monaco-editor/features/contextmenu/register';
import 'monaco-editor/features/cursorUndo/register';
import 'monaco-editor/features/gotoError/register';
import 'monaco-editor/features/hover/register';
import 'monaco-editor/features/parameterHints/register';
import 'monaco-editor/features/placeholderText/register';
import 'monaco-editor/features/snippet/register';
import 'monaco-editor/features/suggest/register';
// The suggest feature above brings only inline completions; the suggestion list is its own module.
import 'monaco-editor/editor/contrib/suggest/browser/suggestController';
import 'monaco-editor/features/wordOperations/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { queryHelperNames } from '@burrowly/core';
import {
  registerQueryCompletions,
  registerQueryHover,
  registerScriptSignatures,
} from './completion-provider';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

/** The language of filter, projection and sort text: see the parser in `@burrowly/core`. */
export const QUERY_LANGUAGE = 'burrowly-query';

monaco.languages.register({ id: QUERY_LANGUAGE });

monaco.languages.setLanguageConfiguration(QUERY_LANGUAGE, {
  // Words include $ and dots, so operators and dotted paths complete as one word.
  wordPattern: /-?\d*\.\d\w*|[\w$][\w$.]*/g,
  comments: { lineComment: '//', blockComment: ['/*', '*/'] },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"', notIn: ['string'] },
    { open: "'", close: "'", notIn: ['string'] },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
  ],
});

monaco.languages.setMonarchTokensProvider(QUERY_LANGUAGE, {
  helpers: [...queryHelperNames, 'new'],
  constants: ['true', 'false', 'null', 'NaN', 'Infinity'],
  tokenizer: {
    root: [
      [/\/\/.*$/, 'comment'],
      [/\/\*/, 'comment', '@comment'],
      // Keys before a colon: operators ($gt) apart from field names.
      [/\$[\w$]*(?=\s*:)/, 'operator'],
      [/[A-Za-z_][\w$]*(?:\.[\w$]+)*(?=\s*:)/, 'key'],
      [/"/, 'string', '@doubleQuoted'],
      [/'/, 'string', '@singleQuoted'],
      [/\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/, 'regexp'],
      [/\$[\w$]+/, 'operator'],
      [
        /[A-Za-z_][\w$]*/,
        { cases: { '@helpers': 'helper', '@constants': 'constant', '@default': 'invalid' } },
      ],
      [/[+-]?(?:0[xX][0-9a-fA-F]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/, 'number'],
      [/[{}()[\]]/, '@brackets'],
      [/[,:]/, 'delimiter'],
    ],
    comment: [
      [/[^/*]+/, 'comment'],
      [/\*\//, 'comment', '@pop'],
      [/[/*]/, 'comment'],
    ],
    doubleQuoted: [
      [/[^\\"]+/, 'string'],
      [/\\./, 'string.escape'],
      [/"/, 'string', '@pop'],
    ],
    singleQuoted: [
      [/[^\\']+/, 'string'],
      [/\\./, 'string.escape'],
      [/'/, 'string', '@pop'],
    ],
  },
});

const LIGHT = 'burrowly-light';
const DARK = 'burrowly-dark';

/** A design token's colour as Monaco wants it: hex without the `#`. */
function token(name: string): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(`--bw-color-${name}`)
    .trim()
    .replace(/^#/, '');
}

function isDark(): boolean {
  const theme = document.documentElement.dataset['theme'];
  if (theme === 'dark' || theme === 'light') return theme === 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Builds the editor theme from the current design tokens, so it follows light and dark. */
function applyTheme(): void {
  const dark = isDark();
  const name = dark ? DARK : LIGHT;
  monaco.editor.defineTheme(name, {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: 'key', foreground: token('primary') },
      { token: 'operator', foreground: token('accent') },
      { token: 'string', foreground: token('success') },
      { token: 'string.escape', foreground: token('warning') },
      { token: 'number', foreground: token('warning') },
      { token: 'regexp', foreground: token('danger') },
      { token: 'helper', foreground: token('primary'), fontStyle: 'bold' },
      { token: 'constant', foreground: token('accent') },
      { token: 'comment', foreground: token('text-muted'), fontStyle: 'italic' },
      { token: 'invalid', foreground: token('danger'), fontStyle: 'underline' },
    ],
    colors: {
      'editor.background': `#${token('surface')}`,
      'editor.foreground': `#${token('text')}`,
      'editorCursor.foreground': `#${token('primary')}`,
      'editor.selectionBackground': `#${token('hover')}`,
      'editorWidget.background': `#${token('surface')}`,
      'editorWidget.border': `#${token('border')}`,
      'editorSuggestWidget.background': `#${token('surface')}`,
      'editorSuggestWidget.border': `#${token('border')}`,
      'editorSuggestWidget.selectedBackground': `#${token('hover')}`,
      'editorHoverWidget.background': `#${token('surface')}`,
      'editorHoverWidget.border': `#${token('border')}`,
      'editorWarning.foreground': `#${token('warning')}`,
    },
  });
  monaco.editor.setTheme(name);
}

registerQueryCompletions(monaco, QUERY_LANGUAGE);
registerQueryHover(monaco, QUERY_LANGUAGE);
registerScriptSignatures(monaco, QUERY_LANGUAGE);

applyTheme();
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
new MutationObserver(applyTheme).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['data-theme'],
});

export { monaco };
