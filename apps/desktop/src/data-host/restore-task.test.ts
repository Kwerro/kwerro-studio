// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { decodeBsonDocument, readDumpMetadata } from '@burrowly/core';
import type { DataBatch, RestoreInspectTaskSummary, RestoreTaskInput } from '@burrowly/shared';
import { BSON } from 'mongodb';
import { afterEach, describe, expect, it } from 'vitest';
import type { TaskContext } from './host';
import { restoreInspectTask, restoreTask } from './restore-task';

const FIXTURES = join(__dirname, '..', 'main', 'transfer', 'fixtures');
const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function context(sent: DataBatch[] = []): TaskContext {
  return {
    signal: new AbortController().signal,
    send: (batch) => {
      sent.push(batch);
      return Promise.resolve();
    },
    endBatches: () => undefined,
    progress: () => undefined,
    batches: async function* () {
      await Promise.resolve();
      yield* [];
    },
  };
}

function scratch(): string {
  const folder = mkdtempSync(join(tmpdir(), 'burrowly-restore-task-'));
  folders.push(folder);
  return folder;
}

const inspect = (path: string, form: 'archive' | 'directory') =>
  restoreInspectTask.run({ path, form }, context()) as Promise<RestoreInspectTaskSummary>;

const summary = ({ namespaces }: RestoreInspectTaskSummary) =>
  namespaces
    .map(({ database, collection, data, file, metadata }) => ({
      database,
      collection,
      data,
      file,
      type: metadata ? (readDumpMetadata(decodeBsonDocument(metadata)).type ?? null) : null,
    }))
    .sort((a, b) => a.collection.localeCompare(b.collection));

describe('restoreInspectTask', () => {
  it('reads the same collections from every form mongodump writes', async () => {
    const forms = [
      await inspect(join(FIXTURES, 'dump', 'fixture'), 'directory'),
      await inspect(join(FIXTURES, 'dump-gzip', 'fixture'), 'directory'),
      await inspect(join(FIXTURES, 'fixture.archive'), 'archive'),
      await inspect(join(FIXTURES, 'fixture.archive.gz'), 'archive'),
    ];
    const strip = (found: RestoreInspectTaskSummary) =>
      summary(found).map(({ database, collection, data, type }) => ({
        database,
        collection,
        data,
        type,
      }));
    for (const found of forms.slice(1)) expect(strip(found)).toEqual(strip(forms[0]!));
    expect(strip(forms[0]!)).toEqual(
      expect.arrayContaining([
        {
          database: 'fixture',
          collection: 'series',
          data: 'system.buckets.series',
          type: 'timeseries',
        },
        { database: 'fixture', collection: 'view', data: null, type: 'view' },
        { database: 'fixture', collection: 'sp ace/é', data: 'sp ace/é', type: 'collection' },
      ]),
    );
    expect(summary(forms[0]!).find(({ collection }) => collection === 'many')?.file).toBe(
      'many.bson',
    );
    expect(forms[2]?.bytes).toBe(readFileSync(join(FIXTURES, 'fixture.archive')).length);
  });

  it('finds databases in a dump’s own folder, and lists its oplog', async () => {
    const root = scratch();
    mkdirSync(join(root, 'shop'));
    mkdirSync(join(root, 'sp%20ace'));
    writeFileSync(join(root, 'oplog.bson'), BSON.serialize({ op: 'i' }));
    writeFileSync(join(root, 'shop', 'a.bson'), BSON.serialize({ _id: 1 }));
    writeFileSync(join(root, 'sp%20ace', 'b.bson'), BSON.serialize({ _id: 1 }));
    const found = await inspect(root, 'directory');
    expect(
      summary(found).map(({ database, collection, file }) => [database, collection, file]),
    ).toEqual([
      ['shop', 'a', 'shop/a.bson'],
      ['sp ace', 'b', 'sp%20ace/b.bson'],
    ]);
    expect(found.others).toEqual([{ name: 'oplog.bson', reason: 'oplog' }]);
  });

  it('follows no link to a file or a folder', async () => {
    const root = scratch();
    const outside = scratch();
    writeFileSync(join(outside, 'secret.bson'), BSON.serialize({ _id: 1 }));
    mkdirSync(join(outside, 'db'));
    mkdirSync(join(root, 'shop'));
    symlinkSync(join(outside, 'secret.bson'), join(root, 'shop', 'leak.bson'));
    symlinkSync(join(outside, 'db'), join(root, 'linked'));
    writeFileSync(join(root, 'shop', 'fine.bson'), BSON.serialize({ _id: 1 }));
    const found = await inspect(root, 'directory');
    expect(summary(found).map(({ collection }) => collection)).toEqual(['fine']);
    await expect(inspect(join(root, 'linked'), 'directory')).rejects.toMatchObject({
      code: 'notAFolder',
    });
  });

  it('marks metadata it cannot read, and refuses a gzip file that is not one', async () => {
    const root = scratch();
    const folder = join(root, 'shop');
    mkdirSync(folder);
    writeFileSync(join(folder, 'a.metadata.json'), '{"options": nope}');
    writeFileSync(join(folder, 'a.bson'), BSON.serialize({ _id: 1 }));
    writeFileSync(join(folder, 'b.metadata.json.gz'), 'not gzip');
    const found = await inspect(folder, 'directory');
    expect(
      found.namespaces.map(({ collection, badMetadata }) => [collection, badMetadata]),
    ).toEqual([
      ['a', true],
      ['b', true],
    ]);
  });

  it('refuses a file that is not an archive, and one that ends inside its list', async () => {
    const root = scratch();
    const text = join(root, 'text.archive');
    writeFileSync(text, 'hello');
    await expect(inspect(text, 'archive')).rejects.toMatchObject({ code: 'notAnArchive' });
    const whole = readFileSync(join(FIXTURES, 'fixture.archive'));
    const cut = join(root, 'cut.archive');
    writeFileSync(cut, whole.subarray(0, 200));
    await expect(inspect(cut, 'archive')).rejects.toMatchObject({ code: 'truncated' });
    const bomb = join(root, 'bad.archive.gz');
    writeFileSync(bomb, Buffer.concat([gzipSync(whole).subarray(0, 40), Buffer.alloc(40, 7)]));
    await expect(inspect(bomb, 'archive')).rejects.toMatchObject({ code: 'badGzip' });
  });

  it('reads only the list of an archive, so a bad checksum further on is not its business', async () => {
    const root = scratch();
    const whole = Buffer.from(readFileSync(join(FIXTURES, 'fixture.archive')));
    whole.writeUInt8(whole.readUInt8(whole.length - 60) ^ 1, whole.length - 60);
    const path = join(root, 'late.archive');
    writeFileSync(path, whole);
    expect((await inspect(path, 'archive')).namespaces.length).toBeGreaterThan(0);
  });
});

describe('restoreTask', () => {
  const read = async (input: RestoreTaskInput) => {
    const sent: DataBatch[] = [];
    const result = await restoreTask.run(input, context(sent));
    return { sent, result: result as { documents: number[]; bytes: number } };
  };

  it('sends each section’s documents with their place in it, from a folder and an archive', async () => {
    const sections = [
      { database: 'fixture', collection: 'many', file: 'many.bson' },
      {
        database: 'fixture',
        collection: 'system.buckets.series',
        file: 'system.buckets.series.bson',
      },
    ];
    const folder = await read({
      path: join(FIXTURES, 'dump', 'fixture'),
      form: 'directory',
      sections,
    });
    const archive = await read({
      path: join(FIXTURES, 'fixture.archive.gz'),
      form: 'archive',
      sections,
    });
    expect(folder.result.documents).toEqual(archive.result.documents);
    expect(folder.result.documents[0]).toBeGreaterThan(0);
    for (const { sent } of [folder, archive]) {
      const firsts = new Map<number, number>();
      for (const batch of sent) {
        const expected = (firsts.get(batch.section ?? -1) ?? 0) + 1;
        expect(batch.first).toBe(expected);
        firsts.set(batch.section ?? -1, expected - 1 + batch.documents);
      }
    }
  });

  it('refuses a section file that would leave the chosen folder', async () => {
    const root = scratch();
    for (const file of ['../escape.bson', 'a/b/c.bson', '/etc/passwd', 'a\\b.bson', '', '.']) {
      await expect(
        read({
          path: root,
          form: 'directory',
          sections: [{ database: 'd', collection: 'c', file }],
        }),
      ).rejects.toMatchObject({ code: 'badSection' });
    }
  });

  it('refuses a section file that is a link', async () => {
    const root = scratch();
    writeFileSync(join(root, 'real.bson'), BSON.serialize({ _id: 1 }));
    symlinkSync(join(root, 'real.bson'), join(root, 'link.bson'));
    await expect(
      read({
        path: root,
        form: 'directory',
        sections: [{ database: 'd', collection: 'c', file: 'link.bson' }],
      }),
    ).rejects.toMatchObject({ code: 'notAFile' });
  });

  it('fails on an archive that ends before its collections do', async () => {
    const root = scratch();
    const whole = readFileSync(join(FIXTURES, 'fixture.archive'));
    const path = join(root, 'cut.archive');
    writeFileSync(path, whole.subarray(0, Math.floor(whole.length * 0.9)));
    await expect(
      read({
        path,
        form: 'archive',
        sections: [{ database: 'fixture', collection: 'many', file: null }],
      }),
    ).rejects.toMatchObject({ code: 'truncated' });
  });

  it('fails on a bad checksum at the end of an archive section', async () => {
    const root = scratch();
    const whole = Buffer.from(readFileSync(join(FIXTURES, 'fixture.archive')));
    whole.writeUInt8(whole.readUInt8(whole.length - 60) ^ 1, whole.length - 60);
    const path = join(root, 'late.archive');
    writeFileSync(path, whole);
    await expect(
      read({
        path,
        form: 'archive',
        sections: [{ database: 'fixture', collection: 'many', file: null }],
      }),
    ).rejects.toBeInstanceOf(Error);
  });
});
