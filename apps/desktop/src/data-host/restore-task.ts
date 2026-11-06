// SPDX-License-Identifier: GPL-3.0-or-later

import { constants } from 'node:fs';
import { lstat, open, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream';
import { promisify } from 'node:util';
import { createGunzip, gunzip } from 'node:zlib';
import {
  ArchiveReader,
  BatchPacker,
  BsonDocumentSplitter,
  BsonEncodeError,
  FileFormatError,
  MAX_BSON_DOCUMENT_BYTES,
  decodeDumpName,
  detectDumpFile,
  dumpCollectionName,
  dumpMetadataDocument,
  encodeBsonDocument,
  encodeDumpName,
  parseDumpMetadata,
  readDumpFileName,
  type DumpMetadata,
} from '@burrowly/core';
import {
  FILE_FAULT,
  MAX_DUMP_NAME_LENGTH,
  MAX_RESTORE_COLLECTIONS,
  MAX_RESTORE_LEFT_OUT,
  RestoreInspectTaskInputSchema,
  RestoreTaskInputSchema,
  type DataBatch,
  type DumpNamespace,
  type RestoreInspectTaskSummary,
  type RestoreLeftOutReason,
  type RestoreTaskInput,
  type RestoreTaskSummary,
} from '@burrowly/shared';
import { dataTask, TaskFailure, type TaskContext } from './host';

/*
 * Reads a dump for main to restore: an archive, plain or gzip, or a folder
 * as mongodump lays it out. Names in a dump are text from a file. They never
 * become paths: a folder's files are found by listing it, regular files
 * only, and main sends back only names this task gave it, which are checked
 * again before they are opened. Metadata is parsed here and goes to main as
 * BSON, so that main never parses a file's text.
 */

const CHUNK_BYTES = 256 * 1024;
const HEAD_BYTES = 4;
const BUCKETS_PREFIX = 'system.buckets.';
/** A metadata file holds one document: anything larger is not one mongodump wrote. */
const MAX_METADATA_BYTES = MAX_BSON_DOCUMENT_BYTES;
/** Entries a folder may hold before it is taken for something other than a dump. */
const MAX_FOLDER_ENTRIES = MAX_RESTORE_COLLECTIONS * 2 + 16;
/** Not followed where the system can refuse it; Windows has no such flag. */
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

const gunzipBytes = promisify(gunzip);

/** A name from a dump, short enough to pass on; undefined when it is too long to be real. */
const passable = (name: string) => (name.length <= MAX_DUMP_NAME_LENGTH ? name : undefined);
const cut = (name: string) => name.slice(0, MAX_DUMP_NAME_LENGTH);

/** What a task may report for an error that ends the reading; anything else is a fault here. */
function readingFault(error: unknown): unknown {
  if (error instanceof FileFormatError || error instanceof TaskFailure) return error;
  const code = (error as NodeJS.ErrnoException).code;
  if (typeof code === 'string' && code.startsWith('Z_')) return new TaskFailure('badGzip');
  if (code === 'ELOOP') return new TaskFailure(`${FILE_FAULT}ELOOP`);
  // Only the system's code: the error's message holds the path.
  if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) {
    return new TaskFailure(`${FILE_FAULT}${code}`);
  }
  return error;
}

/** A file's bytes, unpacked when it is gzip, as plain arrays whose `slice` copies. */
async function* fileChunks(
  path: string,
  gzip: boolean,
  context: TaskContext,
  onRead: (bytes: number) => void,
): AsyncGenerator<Uint8Array> {
  const handle = await open(path, constants.O_RDONLY | NO_FOLLOW).catch((error: unknown) => {
    throw readingFault(error);
  });
  const file = handle.createReadStream({ highWaterMark: CHUNK_BYTES });
  file.on('data', (chunk) => {
    onRead(chunk.length);
  });
  let source: AsyncIterable<Buffer> = file;
  if (gzip) {
    const unpacked = createGunzip({ chunkSize: CHUNK_BYTES });
    // The pipeline passes a read error on to what is read from.
    pipeline(file, unpacked, () => undefined);
    source = unpacked;
  }
  try {
    for await (const chunk of source) {
      if (context.signal.aborted) throw new TaskFailure('cancelled');
      yield new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length);
    }
  } catch (error: unknown) {
    throw readingFault(error);
  } finally {
    file.destroy();
  }
}

/** A regular file, not a link to one. */
async function assertRegularFile(path: string): Promise<number> {
  const found = await lstat(path).catch((error: unknown) => {
    throw readingFault(error);
  });
  if (!found.isFile()) throw new TaskFailure('notAFile');
  return found.size;
}

/** Whether an archive is gzip: its first bytes say. */
async function archiveIsGzip(path: string): Promise<boolean> {
  const file = await open(path, constants.O_RDONLY | NO_FOLLOW).catch((error: unknown) => {
    throw readingFault(error);
  });
  try {
    const head = new Uint8Array(HEAD_BYTES);
    const { bytesRead } = await file.read(head, 0, HEAD_BYTES, 0);
    const kind = detectDumpFile(head.subarray(0, bytesRead));
    if (kind === 'unknown') throw new TaskFailure('notAnArchive');
    return kind === 'gzip';
  } finally {
    await file.close();
  }
}

/** Metadata as main reads it: one BSON document. Undefined when it cannot be read. */
function metadataBytes(
  text: string,
): { metadata: DumpMetadata; bytes: Uint8Array<ArrayBuffer> } | undefined {
  try {
    const metadata = parseDumpMetadata(text);
    return { metadata, bytes: new Uint8Array(encodeBsonDocument(dumpMetadataDocument(metadata))) };
  } catch (error: unknown) {
    if (error instanceof FileFormatError || error instanceof BsonEncodeError) return undefined;
    throw error;
  }
}

/** A collection's own name from the metadata, when there is one. */
const namedIn = (found: ReturnType<typeof metadataBytes>) => found?.metadata.collectionName;

/** Where a type's documents are: a view has none, a time-series collection keeps its buckets. */
function dataOf(collection: string, type: string | undefined): string | null {
  if (type === 'view') return null;
  return type === 'timeseries' ? `${BUCKETS_PREFIX}${collection}` : collection;
}

/** Lists what is left out, up to the limit. */
class Others {
  readonly list: RestoreInspectTaskSummary['others'] = [];

  add(name: string, reason: RestoreLeftOutReason): void {
    if (this.list.length < MAX_RESTORE_LEFT_OUT) this.list.push({ name: cut(name), reason });
  }
}

function addNamespace(namespaces: DumpNamespace[], namespace: DumpNamespace): void {
  if (namespaces.length >= MAX_RESTORE_COLLECTIONS) throw new TaskFailure('tooManyCollections');
  namespaces.push(namespace);
}

/** The collections an archive names, from its start. Its documents are not read. */
async function inspectArchive(path: string, context: TaskContext) {
  const bytes = await assertRegularFile(path);
  const gzip = await archiveIsGzip(path);
  const reader = new ArchiveReader(MAX_BSON_DOCUMENT_BYTES, true);
  const namespaces: DumpNamespace[] = [];
  const others = new Others();
  for await (const chunk of fileChunks(path, gzip, context, () => undefined)) {
    for (const event of reader.push(chunk)) {
      if (event.kind !== 'collection') continue;
      const database = passable(event.db);
      const collection = passable(event.collection);
      if (database === undefined || collection === undefined) {
        others.add(`${event.db}.${event.collection}`, 'badName');
        continue;
      }
      const found = metadataBytes(event.metadata);
      addNamespace(namespaces, {
        database,
        collection,
        metadata: found?.bytes ?? null,
        badMetadata: found === undefined,
        data: dataOf(collection, event.type),
        file: null,
        bytes: null,
      });
    }
    if (reader.listed) break;
  }
  if (!reader.listed) throw new TaskFailure('truncated');
  return { namespaces, others: others.list, bytes };
}

interface FolderFile {
  name: string;
  gzip: boolean;
}

/** A small file's text, unpacked when it is gzip. */
async function readMetadataFile(path: string, gzip: boolean): Promise<string | undefined> {
  const size = await assertRegularFile(path);
  if (size > MAX_METADATA_BYTES) return undefined;
  let bytes: Uint8Array = await readFile(path, { flag: constants.O_RDONLY | NO_FOLLOW });
  if (gzip) {
    try {
      bytes = await gunzipBytes(bytes, { maxOutputLength: MAX_METADATA_BYTES });
    } catch {
      return undefined;
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The dump files of one database's folder. Links and folders in it are not followed. */
async function inspectDatabaseFolder(
  root: string,
  folder: string,
  database: string,
  namespaces: DumpNamespace[],
  others: Others,
  context: TaskContext,
): Promise<number> {
  const entries = await readdir(join(root, folder), { withFileTypes: true });
  if (entries.length > MAX_FOLDER_ENTRIES) throw new TaskFailure('tooManyCollections');
  const metadata = new Map<string, FolderFile>();
  const data = new Map<string, FolderFile>();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = readDumpFileName(entry.name);
    if (!file) continue;
    (file.kind === 'metadata' ? metadata : data).set(file.stem, {
      name: entry.name,
      gzip: file.gzip,
    });
  }

  const relative = (name: string) => (folder === '' ? name : `${folder}/${name}`);
  let total = 0;
  const dataFile = async (stem: string) => {
    const file = data.get(stem);
    if (!file) return { file: null, bytes: null };
    data.delete(stem);
    const bytes = await assertRegularFile(join(root, relative(file.name)));
    total += bytes;
    return { file: relative(file.name), bytes };
  };

  for (const [stem, file] of metadata) {
    if (context.signal.aborted) throw new TaskFailure('cancelled');
    const text = await readMetadataFile(join(root, relative(file.name)), file.gzip);
    const found = text === undefined ? undefined : metadataBytes(text);
    const named = dumpCollectionName(stem, namedIn(found));
    const collection = named === undefined ? undefined : passable(named);
    if (collection === undefined) {
      others.add(file.name, 'badName');
      continue;
    }
    const type = found?.metadata.type;
    const holder = dataOf(collection, type);
    const located =
      holder === null ? { file: null, bytes: null } : await dataFile(encodeDumpName(holder));
    addNamespace(namespaces, {
      database,
      collection,
      metadata: found?.bytes ?? null,
      badMetadata: found === undefined,
      data: holder,
      ...located,
    });
  }

  // Documents with no metadata: mongorestore reads them as plain collections.
  for (const stem of [...data.keys()]) {
    const named = decodeDumpName(stem);
    const collection = named === undefined ? undefined : passable(named);
    if (collection === undefined) {
      others.add(data.get(stem)?.name ?? stem, 'badName');
      continue;
    }
    const located = await dataFile(stem);
    addNamespace(namespaces, {
      database,
      collection,
      metadata: null,
      badMetadata: false,
      data: collection,
      ...located,
    });
  }
  return total;
}

/** The databases of a dump folder, or the one database a folder of dump files is. */
async function inspectDirectory(path: string, context: TaskContext) {
  const found = await lstat(path).catch((error: unknown) => {
    throw readingFault(error);
  });
  if (!found.isDirectory()) throw new TaskFailure('notAFolder');
  const entries = await readdir(path, { withFileTypes: true });
  if (entries.length > MAX_FOLDER_ENTRIES) throw new TaskFailure('tooManyCollections');

  const namespaces: DumpNamespace[] = [];
  const others = new Others();
  let bytes = 0;
  // A dump's own folder holds its databases' folders, and an oplog at most.
  const holdsDumpFiles = entries.some((entry) => {
    const file = entry.isFile() ? readDumpFileName(entry.name) : undefined;
    return file !== undefined && !(file.kind === 'data' && file.stem === 'oplog');
  });
  if (holdsDumpFiles) {
    // mongorestore names the database after such a folder.
    const named = decodeDumpName(basename(path));
    const database = named === undefined ? undefined : passable(named);
    if (database === undefined) throw new TaskFailure('badName');
    bytes += await inspectDatabaseFolder(path, '', database, namespaces, others, context);
    return { namespaces, others: others.list, bytes };
  }

  for (const entry of entries) {
    if (entry.isFile() && readDumpFileName(entry.name)?.stem === 'oplog') {
      others.add(entry.name, 'oplog');
      continue;
    }
    if (!entry.isDirectory()) continue;
    const named = decodeDumpName(entry.name);
    const database = named === undefined ? undefined : passable(named);
    if (database === undefined) {
      others.add(entry.name, 'badName');
      continue;
    }
    bytes += await inspectDatabaseFolder(path, entry.name, database, namespaces, others, context);
  }
  return { namespaces, others: others.list, bytes };
}

/** Lists what a dump holds, and reads its metadata. */
export const restoreInspectTask = dataTask({
  input: RestoreInspectTaskInputSchema,
  run: async ({ path, form }, context): Promise<RestoreInspectTaskSummary> => {
    try {
      return form === 'archive'
        ? await inspectArchive(path, context)
        : await inspectDirectory(path, context);
    } catch (error: unknown) {
      throw readingFault(error);
    }
  },
});

/** Packs one section's documents at a time, with their place in that section. */
class SectionOutbox {
  private readonly packer = new BatchPacker();
  private section = -1;
  private first = 1;
  readonly documents: number[];

  constructor(
    private readonly context: TaskContext,
    sections: number,
  ) {
    this.documents = new Array<number>(sections).fill(0);
  }

  async add(section: number, bytes: Uint8Array): Promise<void> {
    if (section !== this.section) {
      await this.flush();
      this.section = section;
      this.first = (this.documents[section] ?? 0) + 1;
    }
    for (const batch of this.packer.add(bytes)) await this.send(batch);
  }

  async flush(): Promise<void> {
    const last = this.packer.flush();
    if (last) await this.send(last);
  }

  private async send(batch: DataBatch): Promise<void> {
    const { first, section } = this;
    this.first += batch.documents;
    this.documents[section] = (this.documents[section] ?? 0) + batch.documents;
    await this.context.send({ ...batch, first, section });
  }
}

/** A file name this task gave main: one or two plain names, never a way out of the folder. */
function folderFile(root: string, file: string | null): string {
  const parts = file?.split('/') ?? [];
  const plain = (part: string) =>
    part !== '' && part !== '.' && part !== '..' && !/[\\/:\0]/.test(part);
  if (parts.length === 0 || parts.length > 2 || !parts.every(plain)) {
    throw new TaskFailure('badSection');
  }
  return join(root, ...parts);
}

const sectionKey = (database: string, collection: string) => JSON.stringify([database, collection]);

async function readArchive(input: RestoreTaskInput, outbox: SectionOutbox, context: TaskContext) {
  const { path, sections } = input;
  const wanted = new Map(
    sections.map(({ database, collection }, index) => [sectionKey(database, collection), index]),
  );
  await assertRegularFile(path);
  const gzip = await archiveIsGzip(path);
  const reader = new ArchiveReader();
  let bytes = 0;
  const onRead = (read: number) => {
    bytes += read;
  };
  for await (const chunk of fileChunks(path, gzip, context, onRead)) {
    for (const event of reader.push(chunk)) {
      if (event.kind !== 'document') continue;
      const section = wanted.get(sectionKey(event.db, event.collection));
      if (section !== undefined) await outbox.add(section, event.bytes);
    }
    context.progress({ documents: sum(outbox.documents), bytes });
  }
  // The checksums and the end of every collection are known only here.
  reader.finish();
  return bytes;
}

async function readFolder(input: RestoreTaskInput, outbox: SectionOutbox, context: TaskContext) {
  let bytes = 0;
  const onRead = (read: number) => {
    bytes += read;
  };
  for (const [section, { file }] of input.sections.entries()) {
    const path = folderFile(input.path, file);
    await assertRegularFile(path);
    const splitter = new BsonDocumentSplitter();
    for await (const chunk of fileChunks(path, path.endsWith('.gz'), context, onRead)) {
      for (const piece of splitter.push(chunk)) await outbox.add(section, piece.bytes);
      context.progress({ documents: sum(outbox.documents), bytes });
    }
    splitter.finish();
    await outbox.flush();
  }
  return bytes;
}

const sum = (counts: readonly number[]) => counts.reduce((total, count) => total + count, 0);

/** Sends the documents of the sections main asked for, each batch naming its section. */
export const restoreTask = dataTask({
  input: RestoreTaskInputSchema,
  run: async (input, context): Promise<RestoreTaskSummary> => {
    const outbox = new SectionOutbox(context, input.sections.length);
    let bytes: number;
    try {
      bytes =
        input.form === 'archive'
          ? await readArchive(input, outbox, context)
          : await readFolder(input, outbox, context);
      await outbox.flush();
    } catch (error: unknown) {
      throw readingFault(error);
    }
    context.endBatches();
    return { documents: outbox.documents, bytes };
  },
});
