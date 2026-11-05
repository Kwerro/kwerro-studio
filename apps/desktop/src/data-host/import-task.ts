// SPDX-License-Identifier: GPL-3.0-or-later

import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import {
  BatchPacker,
  BsonDecodeError,
  BsonDocumentSplitter,
  BsonEncodeError,
  CSV_INFERENCE_ROWS,
  CsvRowMapper,
  CsvRowReader,
  CsvTypeInference,
  DocumentFieldMapper,
  FieldMappingError,
  FileFormatError,
  JsonDocumentSplitter,
  MAX_BSON_DOCUMENT_BYTES,
  TextChunkDecoder,
  csvFieldNames,
  decodeBsonDocument,
  detectCsvDelimiter,
  detectDumpFile,
  encodeBsonDocument,
  fieldOf,
  readJsonPiece,
  type BsonDocument,
  type BsonPiece,
  type CsvRow,
  type FilePosition,
  type JsonPiece,
} from '@burrowly/core';
import {
  DOCUMENT_FAULT,
  FILE_FAULT,
  IMPORT_MAX_NAME_LENGTH,
  IMPORT_SAMPLE_DOCUMENTS,
  ImportInspectTaskInputSchema,
  ImportTaskInputSchema,
  JOB_REPORT_MAX_FAILURES,
  type CsvDelimiter,
  type DataBatch,
  type DataFault,
  type ImportFormat,
  type ImportInspectTaskInput,
  type ImportInspectTaskSummary,
  type ImportRead,
  type ImportTaskSummary,
  type TextEncoding,
} from '@burrowly/shared';
import { dataTask, TaskFailure, type TaskContext } from './host';

/*
 * Reads a file into batches of BSON for main to write. Only one chunk and
 * the batches main has not taken are in memory, whatever the file's size. A
 * document that cannot be read is counted and the reading goes on; a fault
 * that loses the file's structure ends it, and what came before still goes.
 * Either way the task ends with a summary, so that main's counts are true.
 */

const CHUNK_BYTES = 256 * 1024;
const HEAD_BYTES = 64 * 1024;

interface GoodDocument {
  document: number;
  bytes: Uint8Array;
  hasId: boolean;
}

type Found = GoodDocument | { fault: DataFault } | { empty: number };

/** A file's format, reading chunk by chunk. A throw means the file cannot go on. */
interface DocumentReader {
  push(chunk: Uint8Array): Found[];
  finish(): Found[];
}

const faultAt = (code: string, position: FilePosition): DataFault => ({ ...position, code });

/** The fault for one document. Anything not listed here is a fault in this code. */
function documentFault(error: unknown, position: FilePosition): Found {
  if (error instanceof FileFormatError) return { fault: faultAt(error.code, error.position) };
  if (error instanceof BsonDecodeError || error instanceof BsonEncodeError) {
    return { fault: faultAt(`${DOCUMENT_FAULT}${error.code}`, position) };
  }
  throw error;
}

const encoded = (value: BsonDocument, document: number): GoodDocument => ({
  document,
  bytes: encodeBsonDocument(value),
  hasId: fieldOf(value, '_id') !== undefined,
});

const moverFor = ({ fields }: ImportRead) =>
  fields.length > 0 ? new DocumentFieldMapper(fields) : undefined;

function bsonReader(read: ImportRead): DocumentReader {
  const splitter = new BsonDocumentSplitter();
  const mover = moverFor(read);
  const take = ({ bytes, document, offset }: BsonPiece): Found => {
    const position = { document, offset };
    try {
      const value = decodeBsonDocument(bytes);
      if (mover) return encoded(mover.apply(value, position), document);
      // No mapping: the file's own bytes, once they are known to be sound.
      return { document, bytes, hasId: fieldOf(value, '_id') !== undefined };
    } catch (error: unknown) {
      return documentFault(error, position);
    }
  };
  return {
    push: (chunk) => splitter.push(chunk).map(take),
    finish: () => {
      splitter.finish();
      return [];
    },
  };
}

/** The encoding a file's first bytes declare. Any other text must be UTF-8. */
function declaredEncoding([first, second]: Uint8Array): TextEncoding {
  if (first === 0xff && second === 0xfe) return 'utf-16le';
  return first === 0xfe && second === 0xff ? 'utf-16be' : 'utf-8';
}

function jsonReader(read: ImportRead): DocumentReader {
  const splitter = new JsonDocumentSplitter();
  const mover = moverFor(read);
  const encoder = new TextEncoder();
  let text: TextChunkDecoder | undefined;
  let started = false;
  let last = 0;

  const take = (piece: JsonPiece): Found => {
    const { document, line, column } = piece;
    const position = { document, line, column };
    last = document;
    try {
      const value = readJsonPiece(piece);
      return encoded(mover ? mover.apply(value, position) : value, document);
    } catch (error: unknown) {
      return documentFault(error, position);
    }
  };

  /** UTF-16 becomes UTF-8 here. The splitter reads bytes, so that the rest stays one path. */
  const decoded = (read: () => string) => {
    try {
      return encoder.encode(read());
    } catch {
      throw new FileFormatError('invalidUtf16', { document: last + 1 });
    }
  };

  return {
    push: (chunk) => {
      if (!started) {
        started = true;
        if (declaredEncoding(chunk) !== 'utf-8') text = new TextChunkDecoder();
      }
      const wide = text;
      return splitter.push(wide ? decoded(() => wide.push(chunk)) : chunk).map(take);
    },
    finish: () => {
      const wide = text;
      const found = wide ? splitter.push(decoded(() => wide.finish())).map(take) : [];
      splitter.finish();
      return found;
    },
  };
}

function csvReader({ delimiter, header, ownExport, columns }: ImportRead): DocumentReader {
  const reader = new CsvRowReader(delimiter, { header });
  let mapper: CsvRowMapper | undefined;

  const take = (row: CsvRow): Found => {
    const { document, line } = row;
    // The columns a file has are known at its first row: the header, or the first of the data.
    mapper ??= new CsvRowMapper(columns, reader.header?.length ?? row.cells.length, ownExport);
    try {
      const value = mapper.read(row);
      return value ? encoded(value, document) : { empty: document };
    } catch (error: unknown) {
      return documentFault(error, { document, line });
    }
  };
  return {
    push: (chunk) => reader.push(chunk).map(take),
    finish: () => reader.finish().map(take),
  };
}

const readers = { json: jsonReader, csv: csvReader, bson: bsonReader };

/** Packs documents into batches that say where in the file they start. */
class Outbox {
  private readonly packer = new BatchPacker();
  private held = 0;
  private first = 1;

  constructor(private readonly context: TaskContext) {}

  async add({ bytes, document }: GoodDocument): Promise<void> {
    // A batch has no gaps, so that a place in it always gives a place in the file.
    if (this.held > 0 && document !== this.first + this.held) await this.flush();
    if (this.held === 0) this.first = document;
    this.held += 1;
    for (const batch of this.packer.add(bytes)) await this.send(batch);
  }

  async flush(): Promise<void> {
    const last = this.packer.flush();
    if (last) await this.send(last);
  }

  private async send(batch: DataBatch): Promise<void> {
    const { first } = this;
    this.first += batch.documents;
    this.held -= batch.documents;
    await this.context.send({ ...batch, first });
  }
}

/** What a task may report for an error that ended the reading; a throw is a fault in this code. */
function fatalFault(error: unknown, document: number): DataFault {
  if (error instanceof FileFormatError) return faultAt(error.code, error.position);
  if (error instanceof FieldMappingError) return faultAt('unknownColumn', { document });
  if (error instanceof TaskFailure) return faultAt(error.code, error.position ?? { document });
  const code = (error as NodeJS.ErrnoException).code;
  // Only the system's code: the error's message holds the path.
  if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) {
    return faultAt(`${FILE_FAULT}${code}`, { document });
  }
  throw error;
}

const isCancelled = (error: unknown) => error instanceof TaskFailure && error.code === 'cancelled';

/** The file's chunks as plain byte arrays, whose `slice` copies, unlike a Buffer's. */
async function* chunksOf(path: string, context: TaskContext): AsyncGenerator<Uint8Array> {
  const stream = createReadStream(path, { highWaterMark: CHUNK_BYTES });
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    if (context.signal.aborted) throw new TaskFailure('cancelled');
    yield new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length);
  }
}

interface ReadOptions {
  limit: number | null;
  stopOnFault: boolean;
}

async function readDocuments(
  path: string,
  reader: DocumentReader,
  { limit, stopOnFault }: ReadOptions,
  context: TaskContext,
): Promise<ImportTaskSummary> {
  const outbox = new Outbox(context);
  const summary: ImportTaskSummary = {
    read: 0,
    failed: 0,
    failures: [],
    fatal: null,
    stoppedAtFault: false,
    withoutId: 0,
    bytes: 0,
  };

  /** Takes what was found. True when the reading is over. */
  const take = async (found: Found[]): Promise<boolean> => {
    for (const item of found) {
      if ('empty' in item) continue;
      summary.read += 1;
      if ('fault' in item) {
        summary.failed += 1;
        if (summary.failures.length < JOB_REPORT_MAX_FAILURES) summary.failures.push(item.fault);
        if (stopOnFault) {
          summary.stoppedAtFault = true;
          return true;
        }
      } else {
        if (!item.hasId) summary.withoutId += 1;
        await outbox.add(item);
      }
      if (limit !== null && summary.read >= limit) return true;
    }
    return false;
  };

  const reading = async () => {
    for await (const chunk of chunksOf(path, context)) {
      summary.bytes += chunk.length;
      if (await take(reader.push(chunk))) return;
      context.progress({ documents: summary.read, bytes: summary.bytes });
    }
    await take(reader.finish());
  };

  let cancelled = false;
  const ending = (error: unknown) => {
    if (isCancelled(error)) cancelled = true;
    else summary.fatal = fatalFault(error, summary.read + 1);
  };
  await reading().catch(ending);
  // What was read before a fault is good, and still goes.
  if (!cancelled) await outbox.flush().catch(ending);
  if (!cancelled) context.endBatches();
  return summary;
}

/** Reads a file for main to write, or as much of it as a preview needs. */
export const importTask = dataTask({
  input: ImportTaskInputSchema,
  run: ({ path, read, limit, stopOnFault }, context): Promise<ImportTaskSummary> =>
    readDocuments(path, readers[read.format](read), { limit, stopOnFault }, context),
});

/** The first bytes of a file, to see what it is. */
async function fileHead(path: string): Promise<Uint8Array> {
  const file = await open(path, 'r');
  try {
    const head = new Uint8Array(HEAD_BYTES);
    const { bytesRead } = await file.read(head, 0, HEAD_BYTES, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

/** Whether the bytes could start a BSON file: a document's length and, if in view, its end. */
function startsLikeBson(head: Uint8Array): boolean {
  if (head.length < 5) return false;
  const length = new DataView(head.buffer, head.byteOffset, head.length).getInt32(0, true);
  if (length < 5 || length > MAX_BSON_DOCUMENT_BYTES) return false;
  return length > head.length || head[length - 1] === 0;
}

/** Text starting with `{` or `[`, after any byte order mark. */
function startsLikeJson(text: string): boolean {
  const start = text.trimStart();
  return start.startsWith('{') || start.startsWith('[');
}

/** The head's text. It may end inside a character, but what comes before must decode. */
function headText(head: Uint8Array): string {
  const decoder = new TextChunkDecoder();
  try {
    return decoder.push(head) + (head.length < 3 ? decoder.finish() : '');
  } catch {
    throw new TaskFailure(decoder.encoding === 'utf-8' ? 'invalidUtf8' : 'invalidUtf16');
  }
}

function formatOf(head: Uint8Array, given: ImportFormat | null): ImportFormat {
  if (given) return given;
  // A UTF-16 mark and the first character also read as a plausible BSON length.
  if (declaredEncoding(head) === 'utf-8' && startsLikeBson(head)) return 'bson';
  return startsLikeJson(headText(head)) ? 'json' : 'csv';
}

/** What a CSV file's first rows say about its columns. */
async function inspectCsv(
  { path, header, ownExport }: ImportInspectTaskInput,
  delimiter: CsvDelimiter,
  context: TaskContext,
) {
  const reader = new CsvRowReader(delimiter, { header });
  let inference: CsvTypeInference | undefined;
  let width = 0;
  let seen = 0;
  let fatal: DataFault | null = null;

  const take = (rows: CsvRow[]) => {
    for (const row of rows) {
      if (seen >= CSV_INFERENCE_ROWS) return;
      if (!inference) {
        width = reader.header?.length ?? row.cells.length;
        inference = new CsvTypeInference(width);
      }
      seen += 1;
      if (row.cells.length === width && row.badQuote === undefined) inference.add(row.cells);
    }
  };

  try {
    for await (const chunk of chunksOf(path, context)) {
      take(reader.push(chunk));
      if (seen >= CSV_INFERENCE_ROWS) break;
    }
    if (seen < CSV_INFERENCE_ROWS) take(reader.finish());
  } catch (error: unknown) {
    if (isCancelled(error)) throw error;
    fatal = fatalFault(error, seen + 1);
  }

  const known = width > 0 ? width : (reader.header?.length ?? 0);
  const names = csvFieldNames(reader.header, known, ownExport);
  const types = inference?.result() ?? [];
  return {
    columns: names.map((name, column) => ({
      name: name.slice(0, IMPORT_MAX_NAME_LENGTH),
      type: types[column] ?? ('string' as const),
    })),
    fatal,
    seen,
  };
}

/** A file read as it is, to see what is in it. */
const plainRead = (format: ImportFormat): ImportRead => ({
  format,
  delimiter: ',',
  header: true,
  ownExport: false,
  columns: [],
  fields: [],
});

/** Says what a file is, and sends JSON and BSON's first documents to main. */
export const importInspectTask = dataTask({
  input: ImportInspectTaskInputSchema,
  run: async (input, context): Promise<ImportInspectTaskSummary> => {
    const { path } = input;
    const head = await fileHead(path).catch((error: unknown) => {
      throw new TaskFailure(fatalFault(error, 0).code);
    });
    const kind = detectDumpFile(head);
    if (kind === 'gzip') throw new TaskFailure('compressed');
    if (kind === 'archive') throw new TaskFailure('dumpArchive');

    const format = formatOf(head, input.format);
    const encoding = format === 'bson' ? null : declaredEncoding(head);
    if (format !== 'csv') {
      const reader = readers[format](plainRead(format));
      const options = { limit: IMPORT_SAMPLE_DOCUMENTS, stopOnFault: false };
      const reading = await readDocuments(path, reader, options, context);
      return { format, encoding, csv: null, reading };
    }

    const delimiter = input.delimiter ?? detectCsvDelimiter(headText(head));
    const { columns, fatal, seen } = await inspectCsv(input, delimiter, context);
    const reading: ImportTaskSummary = {
      read: seen,
      failed: 0,
      failures: [],
      fatal,
      stoppedAtFault: false,
      withoutId: 0,
      bytes: 0,
    };
    return { format, encoding, csv: { delimiter, columns }, reading };
  },
});
