// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { ArchiveReader, type ArchiveEvent } from '@burrowly/core';
import type { DataBatch, DumpTaskInput } from '@burrowly/shared';
import { BSON } from 'mongodb';
import { afterEach, describe, expect, it } from 'vitest';
import { dumpTask } from './dump-task';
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

function input(form: DumpTaskInput['form'], gzip = false): DumpTaskInput {
  const folder = mkdtempSync(join(tmpdir(), 'burrowly-dump-task-'));
  folders.push(folder);
  const path = join(folder, 'out');
  if (form === 'directory') mkdirSync(path);
  return {
    path,
    form,
    gzip,
    database: 'shop',
    serverVersion: '8.2.6',
    toolVersion: 'burrowly-test',
    metadata: [
      { collection: 'a', type: 'collection', text: '{"indexes":[]}' },
      { collection: 'b', type: 'collection', text: '{"indexes":[]}' },
      { collection: 'c', type: 'collection', text: '{"indexes":[]}' },
    ],
    sections: ['a', 'b', 'c'],
  };
}

const document = new Uint8Array(BSON.serialize({ _id: 1 }));
const batch = (section?: number): DataBatch => ({
  documents: 1,
  bytes: document,
  ...(section !== undefined && { section }),
});

const events = (bytes: Uint8Array): ArchiveEvent[] => {
  const reader = new ArchiveReader();
  const seen = reader.push(bytes);
  reader.finish();
  return seen;
};

describe('the dump task', () => {
  it('writes a section for every collection, also those with no documents', async () => {
    const asked = input('archive');
    await expect(dumpTask.run(asked, context([batch(1)]))).resolves.toEqual({ documents: 1 });
    const sections = events(readFileSync(asked.path)).filter(({ kind }) => kind === 'end');
    expect(sections).toHaveLength(3);
  });

  it('compresses a whole archive, so that it reads the same once unpacked', async () => {
    const asked = input('archive', true);
    await dumpTask.run(asked, context([batch(0), batch(2)]));
    const plain = input('archive');
    await dumpTask.run(plain, context([batch(0), batch(2)]));
    expect(gunzipSync(readFileSync(asked.path))).toEqual(readFileSync(plain.path));
  });

  it('writes a folder with a file per collection', async () => {
    const asked = input('directory');
    await dumpTask.run(asked, context([batch(0), batch(0)]));
    const folder = join(asked.path, 'shop');
    expect(readdirSync(folder).sort()).toEqual([
      'a.bson',
      'a.metadata.json',
      'b.bson',
      'b.metadata.json',
      'c.bson',
      'c.metadata.json',
      'prelude.json',
    ]);
    expect(readFileSync(join(folder, 'a.bson'))).toHaveLength(document.length * 2);
    expect(readFileSync(join(folder, 'b.bson'))).toHaveLength(0);
  });

  it('compresses each file of a folder but the prelude', async () => {
    const asked = input('directory', true);
    await dumpTask.run(asked, context([batch(0)]));
    const folder = join(asked.path, 'shop');
    expect(gunzipSync(readFileSync(join(folder, 'a.bson.gz')))).toEqual(Buffer.from(document));
    expect(gunzipSync(readFileSync(join(folder, 'a.metadata.json.gz'))).toString()).toBe(
      '{"indexes":[]}',
    );
    expect(JSON.parse(readFileSync(join(folder, 'prelude.json'), 'utf8'))).toMatchObject({
      ServerVersion: '8.2.6',
    });
  });

  it.each([
    ['going back', [batch(1), batch(0)]],
    ['past the end', [batch(3)]],
    ['with no section', [batch()]],
  ])('refuses a batch %s', async (_, batches) => {
    await expect(dumpTask.run(input('archive'), context(batches))).rejects.toThrow('sectionOrder');
  });

  it('gives the system’s code when the disk says no, and no path', async () => {
    const asked = { ...input('archive'), path: '/no/such/folder/secret-name' };
    await expect(dumpTask.run(asked, context([batch(0)]))).rejects.toThrow(/^file-ENOENT$/);
  });

  it('gives the system’s code for a folder it cannot make, and no path', async () => {
    const asked = { ...input('directory'), path: '/no/such/folder/secret-name' };
    await expect(dumpTask.run(asked, context([batch(0)]))).rejects.toThrow(/^file-ENOENT$/);
  });

  it('gives the same code from a compressed file, rather than waiting for ever', async () => {
    const asked = { ...input('archive', true), path: '/no/such/folder/secret-name' };
    await expect(dumpTask.run(asked, context([batch(0)]))).rejects.toThrow(/^file-ENOENT$/);
  });
});
