// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ArchiveWriter, dumpFileNames, dumpPreludeText, encodeDumpName } from '@burrowly/core';
import { DumpTaskInputSchema, type DumpTaskInput, type DumpTaskSummary } from '@burrowly/shared';
import { FileOutput, writing } from './file-output';
import { dataTask, TaskFailure, type TaskContext } from './host';

/** A dump as a series of sections, however its form lays them out. */
interface DumpWriter {
  /** Writes what comes before the documents. */
  open(): Promise<void>;
  begin(section: number): Promise<void>;
  write(bytes: Uint8Array): Promise<void>;
  end(): Promise<void>;
  close(): Promise<void>;
  destroy(): Promise<void>;
}

/** One file: every collection's metadata, then their documents. */
function archiveWriter(input: DumpTaskInput): DumpWriter {
  const { path, gzip, database, serverVersion, toolVersion, metadata, sections } = input;
  const archive = new ArchiveWriter();
  const out = new FileOutput(path, { gzip });
  return {
    open: async () => {
      await out.write(archive.start(serverVersion, toolVersion));
      for (const { collection, type, text } of metadata) {
        await out.write(archive.collection(database, collection, text, type));
      }
      await out.write(archive.endCollections());
    },
    begin: (section) => out.write(archive.begin(database, sections[section] ?? '')),
    write: (bytes) => out.write(archive.document(bytes)),
    end: () => out.write(archive.end()),
    close: () => out.close(),
    destroy: () => out.destroy(),
  };
}

/** A folder for the database, and in it a data file and a metadata file per collection. */
function directoryWriter(input: DumpTaskInput): DumpWriter {
  const { path, gzip, database, serverVersion, toolVersion, metadata, sections } = input;
  const folder = join(path, encodeDumpName(database));
  let out: FileOutput | undefined;

  const writeWhole = async (name: string, text: string) => {
    const file = new FileOutput(join(folder, name), { gzip });
    out = file;
    await file.write(text);
    await file.close();
    out = undefined;
  };

  return {
    open: async () => {
      await mkdir(folder, { mode: 0o700 });
      const prelude = dumpPreludeText(serverVersion, toolVersion);
      const plain = new FileOutput(join(folder, 'prelude.json'));
      out = plain;
      await plain.write(prelude);
      await plain.close();
      out = undefined;
      for (const { collection, text } of metadata) {
        await writeWhole(dumpFileNames(collection, gzip).metadata, text);
      }
    },
    begin: (section) => {
      out = new FileOutput(join(folder, dumpFileNames(sections[section] ?? '', gzip).data), {
        gzip,
      });
      return Promise.resolve();
    },
    write: async (bytes) => {
      await out?.write(bytes);
    },
    end: async () => {
      await out?.close();
      out = undefined;
    },
    close: () => Promise.resolve(),
    destroy: async () => {
      await out?.destroy();
    },
  };
}

/** Writes what main sends. Sections with no documents are written empty, as they are dumped. */
async function writeDump(input: DumpTaskInput, context: TaskContext): Promise<number> {
  const writer = input.form === 'archive' ? archiveWriter(input) : directoryWriter(input);
  let open = -1;
  let documents = 0;
  let bytes = 0;

  const moveTo = async (section: number) => {
    while (open < section) {
      if (open >= 0) await writer.end();
      open += 1;
      if (open < input.sections.length) await writer.begin(open);
    }
  };

  try {
    await writing(() => writer.open());
    for await (const batch of context.batches()) {
      const section = batch.section ?? -1;
      if (section < Math.max(open, 0) || section >= input.sections.length) {
        throw new TaskFailure('sectionOrder');
      }
      await writing(async () => {
        await moveTo(section);
        await writer.write(batch.bytes);
      });
      documents += batch.documents;
      bytes += batch.bytes.length;
      context.progress({ documents, bytes });
    }
    await writing(async () => {
      await moveTo(input.sections.length);
      await writer.close();
    });
    return documents;
  } catch (error: unknown) {
    await writer.destroy();
    throw error;
  }
}

/** Writes a dump in the form mongorestore reads. */
export const dumpTask = dataTask({
  input: DumpTaskInputSchema,
  run: async (input, context): Promise<DumpTaskSummary> => ({
    documents: await writeDump(input, context),
  }),
});
