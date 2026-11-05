// SPDX-License-Identifier: GPL-3.0-or-later

import { once } from 'node:events';
import { createReadStream, createWriteStream, type WriteStream } from 'node:fs';
import { createInterface } from 'node:readline';
import {
  BsonDecodeError,
  BsonEncodeError,
  DocumentFieldMapper,
  decodeBsonDocument,
  encodeBsonDocument,
  toExtendedJsonText,
  type BsonDocument,
} from '@burrowly/core';
import {
  DOCUMENT_FAULT,
  ExportTaskInputSchema,
  FILE_FAULT,
  MAX_CSV_COLUMNS,
  type DataBatch,
  type ExportTaskInput,
  type ExportTaskSummary,
} from '@burrowly/shared';
import { csvField, flattenDocument, protectFormula } from './export-format';
import { dataTask, TaskFailure, type TaskContext } from './host';

const SMALLEST_DOCUMENT = 5;

/** A file written in order, waiting whenever the disk falls behind, so memory stays small. */
class FileOutput {
  private readonly stream: WriteStream;
  private failure: Error | undefined;

  constructor(path: string) {
    // Exported documents may hold personal data: readable by the user only.
    this.stream = createWriteStream(path, { mode: 0o600 });
    this.stream.on('error', (error: Error) => {
      this.failure = error;
    });
  }

  async write(data: string | Uint8Array): Promise<void> {
    if (this.failure) throw this.failure;
    if (!this.stream.write(data)) await once(this.stream, 'drain');
  }

  async close(): Promise<void> {
    if (this.failure) throw this.failure;
    this.stream.end();
    await once(this.stream, 'finish');
  }

  /**
   * Stops writing and waits until the file is closed. The file opens
   * asynchronously: without waiting, an export cancelled at once could
   * create its file after main removed it.
   */
  async destroy(): Promise<void> {
    if (this.stream.closed) return;
    const closed = once(this.stream, 'close').catch(() => undefined);
    this.stream.destroy();
    await closed;
  }
}

/** Passes on only the system's code for a file error: its message holds the path. */
async function writing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) {
      throw new TaskFailure(`${FILE_FAULT}${code}`);
    }
    throw error;
  }
}

/** The documents of a batch, by their lengths. The decoder checks what is inside. */
function* documentsIn({ bytes }: DataBatch): Generator<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (at < bytes.length) {
    const length = at + 4 <= bytes.length ? view.getInt32(at, true) : 0;
    if (length < SMALLEST_DOCUMENT) throw new TaskFailure(`${DOCUMENT_FAULT}bad-length`);
    yield bytes.subarray(at, at + length);
    at += length;
  }
}

/** Decodes and, if the export asks for it, moves fields. */
function reader({ fields }: ExportTaskInput) {
  const mapper = fields.length > 0 ? new DocumentFieldMapper(fields) : undefined;
  return (bytes: Uint8Array, count: number): BsonDocument => {
    try {
      const document = decodeBsonDocument(bytes);
      return mapper ? mapper.apply(document, { document: count }) : document;
    } catch (error: unknown) {
      if (error instanceof BsonDecodeError) throw new TaskFailure(`${DOCUMENT_FAULT}${error.code}`);
      throw error;
    }
  };
}

async function writeJson(input: ExportTaskInput, context: TaskContext): Promise<number> {
  const read = reader(input);
  const out = new FileOutput(input.path);
  let count = 0;
  try {
    await writing(() => out.write('['));
    for await (const batch of context.batches()) {
      for (const bytes of documentsIn(batch)) {
        const text = toExtendedJsonText(read(bytes, count + 1), input.jsonMode);
        await writing(() => out.write(`${count === 0 ? '\n' : ',\n'}${text}`));
        count += 1;
      }
      context.progress({ documents: count, bytes: 0 });
    }
    await writing(() => out.write(count === 0 ? ']\n' : '\n]\n'));
    await writing(() => out.close());
    return count;
  } catch (error: unknown) {
    await out.destroy();
    throw error;
  }
}

/** A BSON file is its documents, one after another, as the server gave them. */
async function writeBson(input: ExportTaskInput, context: TaskContext): Promise<number> {
  const read = reader(input);
  const mapped = input.fields.length > 0;
  const out = new FileOutput(input.path);
  let count = 0;
  try {
    for await (const batch of context.batches()) {
      if (mapped) {
        for (const bytes of documentsIn(batch)) {
          const encoded = encodeDocument(read(bytes, count + 1));
          await writing(() => out.write(encoded));
          count += 1;
        }
      } else {
        await writing(() => out.write(batch.bytes));
        count += batch.documents;
      }
      context.progress({ documents: count, bytes: 0 });
    }
    await writing(() => out.close());
    return count;
  } catch (error: unknown) {
    await out.destroy();
    throw error;
  }
}

function encodeDocument(document: BsonDocument): Uint8Array {
  try {
    return encodeBsonDocument(document);
  } catch (error: unknown) {
    if (error instanceof BsonEncodeError) throw new TaskFailure(`${DOCUMENT_FAULT}${error.code}`);
    throw error;
  }
}

/**
 * CSV needs every column before the first row, and a document anywhere may
 * add one. So the rows go to a temporary file first, as cells by column
 * number, while the columns are collected; then the CSV is written from it.
 * Memory holds the column names only.
 */
async function writeCsv(input: ExportTaskInput, context: TaskContext): Promise<number> {
  const { path, rowsPath, formulaProtection } = input;
  const read = reader(input);
  const columns = new Map<string, number>();
  let count = 0;

  const rows = new FileOutput(rowsPath);
  try {
    for await (const batch of context.batches()) {
      for (const bytes of documentsIn(batch)) {
        const row: [number, string][] = [];
        for (const [field, cell] of flattenDocument(read(bytes, count + 1), formulaProtection)) {
          let column = columns.get(field);
          if (column === undefined) {
            if (columns.size >= MAX_CSV_COLUMNS) throw new TaskFailure('tooManyColumns');
            column = columns.size;
            columns.set(field, column);
          }
          row.push([column, cell]);
        }
        await writing(() => rows.write(`${JSON.stringify(row)}\n`));
        count += 1;
      }
      context.progress({ documents: count, bytes: 0 });
    }
    await writing(() => rows.close());
  } catch (error: unknown) {
    await rows.destroy();
    throw error;
  }

  const out = new FileOutput(path);
  try {
    const header = [...columns.keys()].map((name) =>
      csvField(formulaProtection ? protectFormula(name) : name),
    );
    // No documents, no columns: an empty file rather than a blank line.
    if (header.length > 0) await writing(() => out.write(`${header.join(',')}\r\n`));
    const lines = createInterface({ input: createReadStream(rowsPath), crlfDelay: Infinity });
    for await (const line of lines) {
      if (context.signal.aborted) throw new TaskFailure('cancelled');
      const cells = new Array<string>(columns.size).fill('');
      for (const [column, cell] of JSON.parse(line) as [number, string][]) {
        cells[column] = csvField(cell);
      }
      await writing(() => out.write(`${cells.join(',')}\r\n`));
    }
    await writing(() => out.close());
    return count;
  } catch (error: unknown) {
    await out.destroy();
    throw error;
  }
}

const writers = { json: writeJson, csv: writeCsv, bson: writeBson };

/** Writes the documents main sends to a file, as the export asked. */
export const exportTask = dataTask({
  input: ExportTaskInputSchema,
  run: async (input, context): Promise<ExportTaskSummary> => ({
    documents: await writers[input.format](input, context),
  }),
});
