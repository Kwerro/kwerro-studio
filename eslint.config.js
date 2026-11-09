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
  'rename',
  'createSearchIndex',
  'createSearchIndexes',
  'updateSearchIndex',
  'dropSearchIndex',
  'setProfilingLevel',
  'validateCollection',
  'removeUser',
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
  'collMod',
  'profile',
  'killOp',
  'setParameter',
  'createUser',
  'updateUser',
  'dropUser',
  'dropAllUsersFromDatabase',
  'grantRolesToUser',
  'revokeRolesFromUser',
  'createRole',
  'updateRole',
  'dropRole',
  'dropAllRolesFromDatabase',
  'grantPrivilegesToRole',
  'revokePrivilegesFromRole',
  'grantRolesToRole',
  'revokeRolesFromRole',
  'createSearchIndexes',
  'updateSearchIndex',
  'dropSearchIndex',
  'validate',
  'convertToCapped',
  'compact',
  'reIndex',
].join('|');

/** The write guard's rules for main, shared by the files with exceptions below. */
const WRITE_GUARD = [
  {
    selector: `CallExpression[callee.type='MemberExpression'][callee.property.name=/^(${DRIVER_WRITES})$/]`,
    message: 'Writes go through WriteService in main/edit (read-only enforcement).',
  },
  {
    selector: `CallExpression[callee.property.name='command'] > ObjectExpression:first-child > Property:first-child[key.name=/^(${COMMAND_WRITES})$/]`,
    message: 'Write commands go through WriteService in main/edit (read-only enforcement).',
  },
];

/** A command whose name is not written out here could be anything. */
const COMMAND_GUARD = [
  {
    selector: `CallExpression[callee.property.name='command'] > :first-child:not(ObjectExpression)`,
    message:
      'Commands from the user are checked against the read-only allowlist in main/script/run-command.ts.',
  },
  {
    selector: `CallExpression[callee.property.name='command'] > ObjectExpression:first-child > SpreadElement:first-child`,
    message:
      'Write the command’s name first; commands from the user go through main/script/run-command.ts.',
  },
];

/** A change stream's pipeline from the user is checked in one place. */
const WATCH_GUARD = {
  selector: `CallExpression[callee.property.name='watch'] > :first-child:not(ArrayExpression)`,
  message: 'Change streams from the user open through main/script/watch-service.ts.',
};

/** A pipeline not written out here may hold $out or $merge, which write. */
const PIPELINE_GUARD = {
  selector: `CallExpression[callee.property.name='aggregate'] > :first-child:not(ArrayExpression)`,
  message:
    'Pipelines from the user run through aggregateRead in main/aggregate/read-pipeline.ts, or WriteService when they write.',
};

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
            'apps/desktop/build/*.mjs',
            'vitest.config.ts',
            'vitest.integration.config.ts',
          ],
          // A speed limit, not a guard: the root's configs and scripts/*.mjs are more than 8.
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 16,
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
        ...WRITE_GUARD,
        ...COMMAND_GUARD,
        PIPELINE_GUARD,
        WATCH_GUARD,
      ],
    },
  },
  {
    // The one place a change stream's pipeline from the user reaches the driver.
    files: ['apps/desktop/src/main/script/watch-service.ts'],
    rules: {
      'no-restricted-syntax': ['error', NO_EVAL, ...WRITE_GUARD, ...COMMAND_GUARD, PIPELINE_GUARD],
    },
  },
  {
    // The read-only command allowlist: it checks a command's name and fields before
    // sending it, and reads the profiler with { profile: -1 }, which changes nothing.
    files: ['apps/desktop/src/main/script/run-command.ts'],
    rules: {
      'no-restricted-syntax': ['error', NO_EVAL, WRITE_GUARD[0], PIPELINE_GUARD, WATCH_GUARD],
    },
  },
  {
    // The guarded read path: it refuses $out and $merge before calling the driver.
    files: ['apps/desktop/src/main/aggregate/read-pipeline.ts'],
    rules: {
      'no-restricted-syntax': ['error', NO_EVAL, ...WRITE_GUARD, ...COMMAND_GUARD, WATCH_GUARD],
    },
  },
  {
    // The shell host runs user JavaScript (in QuickJS). It reaches the database
    // only through main, and opens no connection or process of its own.
    files: ['apps/desktop/src/shell-host/**/*.ts'],
    ignores: ['**/*.test.ts', 'apps/desktop/src/shell-host/test-worker-build.ts'],
    languageOptions: { globals: globals.node },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'mongodb', message: 'The shell host reaches the database through main.' },
            {
              name: 'electron',
              allowTypeImports: true,
              message: 'The shell host uses only its parent port.',
            },
          ],
          patterns: [
            {
              group: [
                'node:child_process',
                'node:cluster',
                'node:dgram',
                'node:dns',
                'node:http',
                'node:http2',
                'node:https',
                'node:net',
                'node:tls',
              ],
              message: 'The shell host opens no connection or process; database calls go to main.',
            },
          ],
        },
      ],
    },
  },
  {
    // The data host parses files from anyone. It reads and writes files, and
    // reaches the database only through main, with no connection of its own.
    files: ['apps/desktop/src/data-host/**/*.ts'],
    ignores: ['**/*.test.ts'],
    languageOptions: { globals: globals.node },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'mongodb', message: 'The data host reaches the database through main.' },
            {
              name: 'electron',
              allowTypeImports: true,
              message: 'The data host uses only its parent port.',
            },
          ],
          patterns: [
            {
              group: [
                'node:child_process',
                'node:cluster',
                'node:dgram',
                'node:dns',
                'node:http',
                'node:http2',
                'node:https',
                'node:net',
                'node:tls',
              ],
              message: 'The data host opens no connection or process; database calls go to main.',
            },
          ],
        },
      ],
    },
  },
  {
    // The shell prelude runs inside QuickJS, where no Node.js or Electron API exists.
    files: ['packages/shell/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'electron', message: 'The prelude runs inside QuickJS.' },
            { name: 'mongodb', message: 'The prelude runs inside QuickJS.' },
          ],
          patterns: [{ group: ['node:*'], message: 'The prelude runs inside QuickJS.' }],
        },
      ],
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
