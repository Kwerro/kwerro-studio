// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataBatch, ExportFormat, ExportTaskInput } from '@burrowly/shared';
import { BSON } from 'mongodb';
import { afterEach, describe, expect, it } from 'vitest';
import { exportTask } from './export-task';
import type { TaskContext } from './host';

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function context(batches: DataBatch[]): TaskContext {
  return {
    signal: new AbortController().signal,
    send: () => Promise.resolve(),
    endBatches: () => undefined,
    progress: () => undefined,
    batches: async function* () {
      await Promise.resolve();
      yield* batches;
    },
  };
}

function input(format: ExportFormat): ExportTaskInput {
  const folder = mkdtempSync(join(tmpdir(), 'burrowly-export-task-'));
  folders.push(folder);
  return {
    path: join(folder, 'out'),
    rowsPath: join(folder, 'rows'),
    format,
    jsonMode: 'canonical',
    formulaProtection: true,
    fields: [],
  };
}

const batchOf = (...documents: Uint8Array[]): DataBatch => ({
  documents: documents.length,
  bytes: Buffer.concat(documents),
});

describe('the export task', () => {
  it('writes BSON as it came, even what decoding and encoding would change', async () => {
    // A NaN with a payload: a double holds it, and the value model does not.
    const document = BSON.serialize({ d: NaN });
    const at = document.indexOf(Buffer.from([0x01, 0x64, 0x00])) + 3;
    document[at] = 0x2a;

    const task = input('bson');
    await exportTask.run(task, context([batchOf(document)]));
    expect(readFileSync(task.path).equals(Buffer.from(document))).toBe(true);
  });

  it.skipIf(process.platform === 'win32').each(['json', 'csv', 'bson'] as const)(
    'makes a %s file only the user can read',
    async (format) => {
      const task = input(format);
      await exportTask.run(task, context([batchOf(BSON.serialize({ a: 1 }))]));
      expect(statSync(task.path).mode & 0o777).toBe(0o600);
      if (format === 'csv') expect(statSync(task.rowsPath).mode & 0o777).toBe(0o600);
    },
  );
});
