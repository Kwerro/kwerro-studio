// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  ARCHIVE_MARK,
  BsonDocumentSplitter,
  decodeBsonDocument,
  encodeBsonDocument,
  parseJsonFileDocument,
  toExtendedJsonText,
} from '@burrowly/core';
import {
  DATA_CREDIT_WINDOW,
  ImportInspectTaskSummarySchema,
  ImportTaskSummarySchema,
  type DataBatch,
  type ImportInspectTaskInput,
  type ImportRead,
} from '@burrowly/shared';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { makeLogger } from '../main/connections/test-helpers';
import { DataHostProcess } from '../main/transfer/data-host-process';
import { forkTestDataHost } from '../main/transfer/test-data-host';

const dir = mkdtempSync(join(tmpdir(), 'burrowly-import-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

let files = 0;
function file(contents: string | Uint8Array): string {
  files += 1;
  const path = join(dir, `file-${files}`);
  writeFileSync(path, contents);
  return path;
}

const reading = (format: ImportRead['format'], extra: Partial<ImportRead> = {}): ImportRead => ({
  format,
  delimiter: ',',
  header: true,
  ownExport: false,
  columns: [],
  fields: [],
  ...extra,
});

const hostStarted = () => DataHostProcess.start({ fork: forkTestDataHost, logger: makeLogger() });

function bson(text: string): Uint8Array {
  const parsed = parseJsonFileDocument(text);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return encodeBsonDocument(parsed.value);
}

function documentsOf(batch: DataBatch): string[] {
  const splitter = new BsonDocumentSplitter();
  return splitter
    .push(batch.bytes)
    .map(({ bytes }) => toExtendedJsonText(decodeBsonDocument(bytes), 'canonical'));
}

async function read(
  path: string,
  how: ImportRead,
  { limit = null, stopOnFault = false }: { limit?: number | null; stopOnFault?: boolean } = {},
) {
  const host = await hostStarted();
  const batches: DataBatch[] = [];
  const outcome = await host.run(
    'import',
    { path, read: how, limit, stopOnFault },
    ImportTaskSummarySchema,
    {
      onBatch: (batch) => {
        batches.push(batch);
        return Promise.resolve();
      },
    },
  );
  if (outcome.kind !== 'done') throw new Error(`host: ${JSON.stringify(outcome)}`);
  return {
    batches,
    documents: batches.flatMap(documentsOf),
    firsts: batches.map(({ first }) => first),
    summary: outcome.summary,
  };
}

async function inspect(path: string, extra: Partial<ImportInspectTaskInput> = {}) {
  const host = await hostStarted();
  return host.run(
    'import-inspect',
    { path, format: null, delimiter: null, header: true, ownExport: false, ...extra },
    ImportInspectTaskSummarySchema,
    { onBatch: () => Promise.resolve() },
  );
}

const utf16 = (text: string, bigEndian = false) => {
  const bytes = Buffer.from(`\ufeff${text}`, 'utf16le');
  return bigEndian ? Buffer.from(bytes).swap16() : bytes;
};

describe('reading JSON', () => {
  it('reads an array and keeps each type and the order of keys', async () => {
    const path = file(
      '[{"z":{"$numberLong":"9007199254740993"},"2":1.0,"b":{"$numberDecimal":"1.10"}}, {"a":1}]',
    );
    const { documents, summary } = await read(path, reading('json'));
    expect(documents).toEqual([
      '{"z":{"$numberLong":"9007199254740993"},"2":{"$numberDouble":"1.0"},"b":{"$numberDecimal":"1.10"}}',
      '{"a":{"$numberInt":"1"}}',
    ]);
    expect(summary).toMatchObject({ read: 2, failed: 0, fatal: null, withoutId: 2 });
  });

  it('reads documents one after another, and says where each batch starts', async () => {
    const { firsts, summary } = await read(file('{"_id":1}\n{"_id":2}\n'), reading('json'));
    expect(firsts).toEqual([1]);
    expect(summary).toMatchObject({ read: 2, withoutId: 0 });
  });

  it.each([
    ['little', false],
    ['big', true],
  ])('reads UTF-16, %s endian, with a character across two chunks', async (_name, big) => {
    // The pad puts the emoji's two halves on either side of the 256 KiB chunk.
    const pad = 'x'.repeat(128 * 1024 - 10);
    const path = file(utf16(`{"a":"${pad}😀"}\n{"b":"é"}`, big));
    const { documents, summary } = await read(path, reading('json'));
    expect(summary).toMatchObject({ read: 2, failed: 0, fatal: null });
    expect(documents[0]?.endsWith('😀"}')).toBe(true);
    expect(documents[1]).toBe('{"b":"é"}');
  });

  it('counts a bad document and goes on, with no gap inside a batch', async () => {
    const path = file('{"a":1}\n{"a":01}\n{"a":3}\n{"a":4}\n');
    const { documents, firsts, summary } = await read(path, reading('json'));
    expect(documents).toHaveLength(3);
    expect(firsts).toEqual([1, 3]);
    expect(summary).toMatchObject({ read: 4, failed: 1 });
    expect(summary.failures).toEqual([
      expect.objectContaining({ code: 'invalidNumber', document: 2, line: 2 }),
    ]);
  });

  it('still sends the documents before a fault that ends the file', async () => {
    const path = file('{"a":1}\n{"a":2}\nnot json');
    const { documents, summary } = await read(path, reading('json'));
    expect(documents).toHaveLength(2);
    expect(summary.fatal).toMatchObject({ code: 'notADocument', document: 3 });
  });

  it('ends at UTF-16 that does not decode, at the first document it could not reach', async () => {
    const lone = Buffer.from([0x00, 0xd8, 0x41, 0x00]);
    const path = file(Buffer.concat([utf16('{"a":1}\n'), lone]));
    const { summary } = await read(path, reading('json'));
    // The chunk fails whole, so the place is where it starts, and nothing of it is claimed read.
    expect(summary).toMatchObject({ read: 0, fatal: { code: 'invalidUtf16', document: 1 } });
  });

  it('moves fields, and a clash stays with its document', async () => {
    const path = file('{"a":1,"b":2}\n{"a":1,"c":2}\n');
    const fields = [{ source: 'a', target: 'c' }];
    const { documents, summary } = await read(path, reading('json', { fields }));
    expect(documents).toEqual(['{"c":{"$numberInt":"1"},"b":{"$numberInt":"2"}}']);
    expect(summary.failures).toEqual([
      expect.objectContaining({ code: 'fieldClash', document: 2 }),
    ]);
  });
});

describe('reading BSON', () => {
  const first = bson('{"z":1,"2":2,"b":{"$numberLong":"3"}}');
  const second = bson('{"_id":2}');

  it('passes documents on byte for byte', async () => {
    const path = file(Buffer.concat([first, second]));
    const { batches, summary } = await read(path, reading('bson'));
    expect(Buffer.concat(batches.map(({ bytes }) => bytes))).toEqual(
      Buffer.concat([first, second]),
    );
    expect(summary).toMatchObject({ read: 2, failed: 0, withoutId: 1 });
  });

  it('keeps what only the file’s own bytes hold: array keys out of order', async () => {
    const odd = bson('{"a":[1]}');
    const key = odd.indexOf(0x30); // "0", the array's one key
    odd[key] = 0x39;
    const { batches } = await read(file(odd), reading('bson'));
    expect(batches[0]?.bytes).toEqual(odd);
  });

  it('counts a document that does not decode, by where it starts', async () => {
    const broken = Uint8Array.from(second);
    broken[4] = 0x7f; // not a type
    const path = file(Buffer.concat([first, broken, second]));
    const { documents, firsts, summary } = await read(path, reading('bson'));
    expect(documents).toHaveLength(2);
    expect(firsts).toEqual([1, 3]);
    expect(summary.failures).toEqual([
      expect.objectContaining({ document: 2, offset: first.length }),
    ]);
    expect(summary.failures[0]?.code).toMatch(/^document-/);
  });

  it('still sends the documents before a length that loses the file', async () => {
    const path = file(Buffer.concat([first, second, Buffer.from([1, 0, 0, 0, 0])]));
    const { documents, summary } = await read(path, reading('bson'));
    expect(documents).toHaveLength(2);
    expect(summary.fatal).toMatchObject({ code: 'bad-length', document: 3 });
  });

  it('reports a file cut short', async () => {
    const path = file(first.subarray(0, first.length - 2));
    const { summary } = await read(path, reading('bson'));
    expect(summary.fatal).toMatchObject({ code: 'truncated', document: 1 });
  });

  it('encodes again only when fields move', async () => {
    const fields = [{ source: 'z', target: 'y' }];
    const { documents } = await read(file(first), reading('bson', { fields }));
    expect(documents[0]?.startsWith('{"y":')).toBe(true);
  });
});

describe('reading CSV', () => {
  const columns = [
    { column: 0, target: '_id', type: 'int32' as const },
    { column: 1, target: 'who.name', type: 'string' as const },
  ];

  it('makes documents by the mapping, and a skipped column is left out', async () => {
    const { documents, summary } = await read(
      file('id,name,other\n1,Ann,x\n2,Bo,y\n'),
      reading('csv', { columns }),
    );
    expect(documents).toEqual([
      '{"_id":{"$numberInt":"1"},"who":{"name":"Ann"}}',
      '{"_id":{"$numberInt":"2"},"who":{"name":"Bo"}}',
    ]);
    expect(summary).toMatchObject({ read: 2, failed: 0, withoutId: 0 });
  });

  it('reads a file without a header, and counts its first row as a document', async () => {
    const { documents } = await read(file('1,Ann\n'), reading('csv', { columns, header: false }));
    expect(documents).toHaveLength(1);
  });

  it('counts a value that does not fit, by row and column, and goes on', async () => {
    const { documents, firsts, summary } = await read(
      file('id,name\n1,a\nnot a number,b\n3,c\n'),
      reading('csv', { columns }),
    );
    expect(documents).toHaveLength(2);
    expect(firsts).toEqual([1, 3]);
    expect(summary.failures).toEqual([
      { code: 'valueDoesNotFit', document: 2, line: 3, column: 1 },
    ]);
  });

  it('keeps places right past a row with nothing in the mapped columns', async () => {
    const { firsts, summary } = await read(
      file('id,name,other\n1,a,x\n,,y\n3,c,z\n'),
      reading('csv', { columns }),
    );
    expect(firsts).toEqual([1, 3]);
    expect(summary).toMatchObject({ read: 2, failed: 0 });
  });

  it('still sends the rows before a quote never closed', async () => {
    const { documents, summary } = await read(
      file('id,name\n1,a\n2,"never closed\n'),
      reading('csv', { columns }),
    );
    expect(documents).toHaveLength(1);
    expect(summary.fatal).toMatchObject({ code: 'unterminatedString' });
  });

  it('refuses a mapping that names a column the file does not have', async () => {
    const wide = [{ column: 5, target: 'x', type: 'string' as const }];
    const { summary } = await read(file('a,b\n1,2\n'), reading('csv', { columns: wide }));
    expect(summary.fatal).toMatchObject({ code: 'unknownColumn' });
  });
});

describe('how a reading ends', () => {
  const bad = (count: number) => '{"a":01}\n'.repeat(count);

  it('stops at the limit, counting bad documents too', async () => {
    const { documents, summary } = await read(file(bad(50)), reading('json'), { limit: 5 });
    expect(documents).toEqual([]);
    expect(summary).toMatchObject({ read: 5, failed: 5 });
  });

  it('keeps the first faults and counts the rest', async () => {
    const { summary } = await read(file(bad(50)), reading('json'));
    expect(summary.failed).toBe(50);
    expect(summary.failures).toHaveLength(20);
  });

  it('stops at the first bad document when asked, and sends what came before', async () => {
    const path = file(`{"a":1}\n${bad(1)}{"a":3}\n`);
    const { documents, summary } = await read(path, reading('json'), { stopOnFault: true });
    expect(documents).toHaveLength(1);
    expect(summary).toMatchObject({ read: 2, failed: 1, stoppedAtFault: true });
  });

  it('gives the system’s code for a file it cannot open, and not the path', async () => {
    const { summary } = await read(join(dir, 'secret-name'), reading('json'));
    expect(summary.fatal).toMatchObject({ code: 'file-ENOENT' });
    expect(JSON.stringify(summary)).not.toContain('secret-name');
  });

  it('holds no text from the file in what it reports', async () => {
    const path = file('{"a":01,"MARKER-VALUE":1}\n{"MARKER-KEY"');
    const { summary } = await read(path, reading('json'));
    expect(JSON.stringify(summary)).not.toContain('MARKER');
  });

  const large = () => {
    const line = `{"a":"${'x'.repeat(200)}"}\n`;
    return file(line.repeat(100_000));
  };

  it('reads no further than the window while main is busy', async () => {
    const path = large();
    const host = await hostStarted();
    let reached = 0;
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let batches = 0;
    const outcome = host.run(
      'import',
      { path, read: reading('json'), limit: null, stopOnFault: false },
      ImportTaskSummarySchema,
      {
        onBatch: async () => {
          batches += 1;
          await held;
        },
        onProgress: ({ documents }) => {
          reached = Math.max(reached, documents);
        },
      },
    );
    await vi.waitFor(() => {
      expect(batches).toBe(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    // One batch being written, the window in flight, and the chunk being read.
    expect(reached).toBeLessThan((DATA_CREDIT_WINDOW + 3) * 1000 + 2_000);
    release();
    const ended = await outcome;
    expect(ended).toMatchObject({ kind: 'done', summary: { read: 100_000 } });
  });

  it('ends with a summary when cancelled, having sent what it had', async () => {
    const path = large();
    const host = await hostStarted();
    let batches = 0;
    const outcome = host.run(
      'import',
      { path, read: reading('json'), limit: null, stopOnFault: false },
      ImportTaskSummarySchema,
      {
        onBatch: () => {
          batches += 1;
          if (batches === 2) host.cancel();
          return Promise.resolve();
        },
      },
    );
    const ended = await outcome;
    expect(ended.kind).toBe('done');
    if (ended.kind === 'done') expect(ended.summary.read).toBeLessThan(100_000);
  });
});

describe('inspecting a file', () => {
  const done = async (...args: Parameters<typeof inspect>) => {
    const outcome = await inspect(...args);
    if (outcome.kind !== 'done') throw new Error(`host: ${JSON.stringify(outcome)}`);
    return outcome.summary;
  };

  it('tells the formats apart by their contents', async () => {
    expect(await done(file('[{"a":1}]'))).toMatchObject({ format: 'json', encoding: 'utf-8' });
    expect(await done(file('  {"a":1}\n'))).toMatchObject({ format: 'json' });
    expect(await done(file(bson('{"a":1}')))).toMatchObject({ format: 'bson', encoding: null });
    expect(await done(file('a,b\n1,2\n'))).toMatchObject({ format: 'csv' });
  });

  it('tells BSON from text that starts with a brace', async () => {
    // 0x7b, 123, is also a length: a small document may start with "{".
    const value = bson(`{"a":"${'x'.repeat(110)}"}`);
    expect(value[0]).toBe(0x7b);
    expect(await done(file(value))).toMatchObject({ format: 'bson' });
  });

  it('takes the format it is given', async () => {
    expect(await done(file('{"a":1}\n'), { format: 'csv' })).toMatchObject({ format: 'csv' });
  });

  it('sees a UTF-16 file by its mark', async () => {
    expect(await done(file(utf16('{"a":1}')))).toMatchObject({
      format: 'json',
      encoding: 'utf-16le',
    });
    expect(await done(file(utf16('a;b\n1;2\n', true)))).toMatchObject({
      format: 'csv',
      encoding: 'utf-16be',
      csv: { delimiter: ';' },
    });
  });

  it('refuses compressed files and dumps by what they are', async () => {
    expect(await inspect(file(gzipSync('{"a":1}')))).toEqual({
      kind: 'failed',
      code: 'compressed',
    });
    const archive = Buffer.concat([Buffer.from(ARCHIVE_MARK), Buffer.alloc(8)]);
    expect(await inspect(file(archive))).toEqual({ kind: 'failed', code: 'dumpArchive' });
  });

  it('finds a CSV file’s delimiter, columns and types', async () => {
    const summary = await done(file('id;name;when\n1;Ann;2026-01-02\n2;Bo;2026-01-03\n'));
    expect(summary.csv).toEqual({
      delimiter: ';',
      columns: [
        { name: 'id', type: 'int32' },
        { name: 'name', type: 'string' },
        { name: 'when', type: 'date' },
      ],
    });
  });

  it('names the columns of a file without a header', async () => {
    const summary = await done(file('1,x\n2,y\n'), { header: false });
    expect(summary.csv?.columns.map(({ name }) => name)).toEqual(['field1', 'field2']);
  });

  it('keeps `007` as text, and looks at no more rows than it says', async () => {
    const rows = Array.from({ length: 1_000 }, (_, row) => `${row}`).join('\n');
    const summary = await done(file(`code\n007\n${rows}\nnot a number\n`));
    expect(summary.csv?.columns).toEqual([{ name: 'code', type: 'string' }]);
    const late = await done(file(`code\n${rows}\n1\n2\nnot a number\n`));
    expect(late.csv?.columns).toEqual([{ name: 'code', type: 'int32' }]);
  });

  it('shortens a very long column name', async () => {
    const summary = await done(file(`${'n'.repeat(5_000)},b\n1,2\n`));
    expect(summary.csv?.columns[0]?.name).toHaveLength(1_024);
  });

  it('lets a bad byte in a JSON document stay that document’s fault', async () => {
    const bytes = Buffer.concat([
      Buffer.from('{"a":"'),
      Buffer.from([0xff]),
      Buffer.from('"}\n{"b":1}\n'),
    ]);
    const summary = await done(file(bytes), { format: 'json' });
    expect(summary.reading).toMatchObject({ read: 2, failed: 1 });
  });

  it('reads an empty file as a CSV with no columns', async () => {
    expect(await done(file(''))).toMatchObject({ format: 'csv', csv: { columns: [] } });
  });

  it('gives only a code for a file it cannot open', async () => {
    expect(await inspect(join(dir, 'gone'))).toEqual({ kind: 'failed', code: 'file-ENOENT' });
  });
});
