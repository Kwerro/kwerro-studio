// SPDX-License-Identifier: GPL-3.0-or-later

import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const NO_EVAL = {
  selector: "CallExpression[callee.name='eval'], NewExpression[callee.name='Function']",
  message: 'eval and new Function are forbidden (CSP and security policy).',
};

/** Driver methods that change data or schema. */
const DRIVER_WRITES = [
  'insertOne',
  'insertMany',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'bulkWrite',
  'drop',
  'dropDatabase',
  'dropCollection',
  'createCollection',
  'createIndex',
  'createIndexes',
  'dropIndex',
  'dropIndexes',
  'renameCollection',
].join('|');

/** Server commands that change data or schema, as the first key of `db.command({...})`. */
const COMMAND_WRITES = [
  'insert',
  'update',
  'delete',
  'findAndModify',
  'findandmodify',
  'bulkWrite',
  'drop',
  'dropDatabase',
  'create',
  'createIndexes',
  'dropIndexes',
  'renameCollection',
  'applyOps',
].join('|');

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/out/**',
      '**/dist/**',
      '**/release/**',
      '**/coverage/**',
      '**/test-results/**',
      '**/playwright-report/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: [
            '*.js',
            'scripts/*.mjs',
            'vitest.config.ts',
            'vitest.integration.config.ts',
          ],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // Also catches window.eval(…) and Function(…) without `new`.
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-syntax': ['error', NO_EVAL],
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { globals: globals.node },
  },
  {
    files: ['apps/desktop/src/main/**/*.ts', 'apps/desktop/src/preload/**/*.ts'],
    languageOptions: { globals: globals.node },
  },
  {
    // One write path: only the write service in main/edit may change data, so the
    // read-only check in front of it cannot be skipped. Tests seed data directly.
    files: ['apps/desktop/src/main/**/*.ts'],
    ignores: [
      'apps/desktop/src/main/edit/**',
      '**/*.test.ts',
      'apps/desktop/src/main/test-mongod.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        NO_EVAL,
        {
          selector: `CallExpression[callee.type='MemberExpression'][callee.property.name=/^(${DRIVER_WRITES})$/]`,
          message: 'Writes go through WriteService in main/edit (read-only enforcement).',
        },
        {
          selector: `CallExpression[callee.property.name='command'] > ObjectExpression:first-child > Property:first-child[key.name=/^(${COMMAND_WRITES})$/]`,
          message: 'Write commands go through WriteService in main/edit (read-only enforcement).',
        },
        {
          // A pipeline not written out here may hold $out or $merge, which write.
          selector: `CallExpression[callee.property.name='aggregate'] > :first-child:not(ArrayExpression)`,
          message:
            'Pipelines from the user run through aggregateRead in main/aggregate/read-pipeline.ts, or WriteService when they write.',
        },
      ],
    },
  },
  {
    // The guarded read path: it refuses $out and $merge before calling the driver.
    files: ['apps/desktop/src/main/aggregate/read-pipeline.ts'],
    rules: {
      'no-restricted-syntax': ['error', NO_EVAL],
    },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'electron',
              message: 'The renderer must not import Electron. Use window.burrowly.',
            },
            { name: 'mongodb', message: 'The renderer never touches MongoDB. Go through IPC.' },
          ],
          patterns: [{ group: ['node:*'], message: 'The renderer has no Node.js access.' }],
        },
      ],
    },
  },
  {
    files: ['**/*.test.{ts,tsx}', '**/e2e/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/unbound-method': 'off',
    },
  },
);
