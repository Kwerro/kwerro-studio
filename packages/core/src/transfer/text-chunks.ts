// SPDX-License-Identifier: GPL-3.0-or-later

// The core has no platform types, but every place it runs has this one.
declare const TextDecoder: new (
  label: TextFileEncoding,
  options: { fatal: boolean; ignoreBOM: boolean },
) => { decode: (bytes?: Uint8Array, options?: { stream: boolean }) => string };

export type TextFileEncoding = 'utf-8' | 'utf-16le' | 'utf-16be';

const MARK_BYTES = 3;

/** Which encoding a file's first bytes declare. With no mark, UTF-8. */
function markedEncoding(bytes: Uint8Array): { encoding: TextFileEncoding; markBytes: number } {
  const [first, second, third] = bytes;
  if (first === 0xef && second === 0xbb && third === 0xbf) {
    return { encoding: 'utf-8', markBytes: 3 };
  }
  if (first === 0xff && second === 0xfe) return { encoding: 'utf-16le', markBytes: 2 };
  if (first === 0xfe && second === 0xff) return { encoding: 'utf-16be', markBytes: 2 };
  return { encoding: 'utf-8', markBytes: 0 };
}

/**
 * Turns a file's chunks into text. Excel and Windows PowerShell often write
 * UTF-16, and say so with a byte order mark, which is dropped here; any
 * other file must be UTF-8. Bytes that are not valid text throw, and the
 * error holds none of them. A character may span two chunks.
 */
export class TextChunkDecoder {
  private held = new Uint8Array(0);
  private decoder: InstanceType<typeof TextDecoder> | undefined;
  /** Until the first bytes are in, the encoding is taken to be UTF-8. */
  encoding: TextFileEncoding = 'utf-8';

  push(chunk: Uint8Array): string {
    if (this.decoder) return this.decoder.decode(chunk, { stream: true });
    const bytes = new Uint8Array(this.held.length + chunk.length);
    bytes.set(this.held);
    bytes.set(chunk, this.held.length);
    if (bytes.length >= MARK_BYTES) return this.begin(bytes);
    this.held = bytes;
    return '';
  }

  /** The file has ended: it must not stop inside a character. */
  finish(): string {
    const text = this.decoder ? '' : this.begin(this.held);
    return text + (this.decoder?.decode() ?? '');
  }

  private begin(bytes: Uint8Array): string {
    const { encoding, markBytes } = markedEncoding(bytes);
    this.encoding = encoding;
    this.decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: true });
    return this.decoder.decode(bytes.subarray(markBytes), { stream: true });
  }
}
