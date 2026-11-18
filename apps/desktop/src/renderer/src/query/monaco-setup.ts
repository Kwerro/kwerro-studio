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
// Ctrl/Cmd+F: the search bar of the document and script editors (see `search` on QueryEditor).
import 'monaco-editor/features/find/register';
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
import { registerShellEditorHelp } from '../shell/shell-editor-providers';
import { editorTheme } from './editor-theme';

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
      // Script chains: `db`, a method called (`.find(`, or `find(` in the short form), and a
      // collection or property after a dot. A bare word anywhere else is still a mistake.
      [/\bdb\b(?=\s*\.)/, 'keyword'],
      [/(\.)(\s*)([A-Za-z_][\w$]*)(?=\s*\()/, ['delimiter', '', 'method']],
      [/(\.)(\s*)([A-Za-z_][\w$]*)/, ['delimiter', '', 'property']],
      [
        /[A-Za-z_][\w$]*(?=\s*\()/,
        { cases: { '@helpers': 'helper', '@constants': 'constant', '@default': 'method' } },
      ],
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

/** The shell's input: JavaScript, coloured by a small tokenizer of ours (no language service). */
export const SHELL_LANGUAGE = 'burrowly-shell';

monaco.languages.register({ id: SHELL_LANGUAGE });

monaco.languages.setLanguageConfiguration(SHELL_LANGUAGE, {
  wordPattern: /-?\d*\.\d\w*|[\w$]+/g,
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
    { open: '`', close: '`', notIn: ['string'] },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
    { open: '`', close: '`' },
  ],
});

monaco.languages.setMonarchTokensProvider(SHELL_LANGUAGE, {
  keywords: [
    'async',
    'await',
    'break',
    'case',
    'catch',
    'class',
    'const',
    'continue',
    'default',
    'delete',
    'do',
    'else',
    'export',
    'extends',
    'finally',
    'for',
    'function',
    'if',
    'import',
    'in',
    'instanceof',
    'let',
    'new',
    'of',
    'return',
    'static',
    'super',
    'switch',
    'this',
    'throw',
    'try',
    'typeof',
    'var',
    'void',
    'while',
    'yield',
  ],
  helpers: [...queryHelperNames, 'print', 'printjson', 'db'],
  constants: ['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'],
  tokenizer: {
    root: [
      [/\/\/.*$/, 'comment'],
      [/\/\*/, 'comment', '@comment'],
      [/"/, 'string', '@doubleQuoted'],
      [/'/, 'string', '@singleQuoted'],
      [/`/, 'string', '@template'],
      [/\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*(?=\s*[.,;)\]}]|\s*$)/, 'regexp'],
      [/\$[\w$]+/, 'operator'],
      [
        /[A-Za-z_$][\w$]*/,
        {
          cases: {
            '@keywords': 'keyword',
            '@helpers': 'helper',
            '@constants': 'constant',
            '@default': 'identifier',
          },
        },
      ],
      [/(?:0[xX][0-9a-fA-F]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)n?/, 'number'],
      [/[{}()[\]]/, '@brackets'],
      [/[,:;]/, 'delimiter'],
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
    template: [
      [/[^\\`$]+/, 'string'],
      [/\\./, 'string.escape'],
      [/\$\{/, { token: 'delimiter', next: '@templateExpression' }],
      [/\$/, 'string'],
      [/`/, 'string', '@pop'],
    ],
    templateExpression: [[/\}/, { token: 'delimiter', next: '@pop' }], { include: 'root' }],
  },
});

/** A design token's colour as Monaco wants it: hex without the `#`. */
function token(name: string): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(`--bw-color-${name}`)
    .trim()
    .replace(/^#/, '');
}

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const forcedColorsQuery = window.matchMedia('(forced-colors: active)');
const moreContrastQuery = window.matchMedia('(prefers-contrast: more)');

/** Builds the editor theme from the current design tokens, so it follows the app's theme. */
function applyTheme(): void {
  const dark = darkQuery.matches;
  const { name, own } = editorTheme({ dark, forcedColors: forcedColorsQuery.matches });
  if (!own) {
    monaco.editor.setTheme(name);
    return;
  }
  monaco.editor.defineTheme(name, {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: 'key', foreground: token('primary') },
      { token: 'operator', foreground: token('accent-text') },
      { token: 'string', foreground: token('success') },
      { token: 'string.escape', foreground: token('warning') },
      { token: 'number', foreground: token('warning') },
      { token: 'regexp', foreground: token('danger') },
      { token: 'helper', foreground: token('primary'), fontStyle: 'bold' },
      { token: 'constant', foreground: token('accent-text') },
      { token: 'keyword', foreground: token('accent-text'), fontStyle: 'bold' },
      { token: 'method', foreground: token('primary') },
      { token: 'property', foreground: token('text') },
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
registerShellEditorHelp(monaco, SHELL_LANGUAGE);

applyTheme();
for (const query of [darkQuery, forcedColorsQuery, moreContrastQuery]) {
  query.addEventListener('change', applyTheme);
}

export { monaco };
