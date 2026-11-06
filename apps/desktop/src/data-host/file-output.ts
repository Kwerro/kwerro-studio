// SPDX-License-Identifier: GPL-3.0-or-later

import { once } from 'node:events';
import { createWriteStream, type WriteStream } from 'node:fs';
import { createGzip, type Gzip } from 'node:zlib';
import { FILE_FAULT } from '@burrowly/shared';
import { TaskFailure } from './host';

/** A file written in order, waiting whenever the disk falls behind, so memory stays small. */
export class FileOutput {
  private readonly stream: WriteStream;
  private readonly gzip: Gzip | undefined;
  private failure: Error | undefined;

  constructor(path: string, { gzip = false }: { gzip?: boolean } = {}) {
    // Exported documents may hold personal data: readable by the user only.
    this.stream = createWriteStream(path, { mode: 0o600 });
    this.stream.on('error', (error: Error) => {
      this.failure = error;
      // Whoever waits on the compressor learns of the file's failure from it.
      this.gzip?.destroy(error);
    });
    if (gzip) {
      this.gzip = createGzip();
      this.gzip.on('error', (error: Error) => {
        this.failure ??= error;
      });
      this.gzip.pipe(this.stream);
    }
  }

  async write(data: string | Uint8Array): Promise<void> {
    if (this.failure) throw this.failure;
    const entry = this.gzip ?? this.stream;
    if (!entry.write(data)) await once(entry, 'drain');
  }

  async close(): Promise<void> {
    if (this.failure) throw this.failure;
    (this.gzip ?? this.stream).end();
    await once(this.stream, 'finish');
  }

  /**
   * Stops writing and waits until the file is closed. The file opens
   * asynchronously: without waiting, an export cancelled at once could
   * create its file after main removed it.
   */
  async destroy(): Promise<void> {
    this.gzip?.destroy();
    if (this.stream.closed) return;
    const closed = once(this.stream, 'close').catch(() => undefined);
    this.stream.destroy();
    await closed;
  }
}

/** Passes on only the system's code for a file error: its message holds the path. */
export async function writing<T>(work: () => Promise<T>): Promise<T> {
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
