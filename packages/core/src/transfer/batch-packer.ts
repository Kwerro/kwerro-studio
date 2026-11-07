// SPDX-License-Identifier: GPL-3.0-or-later

import { DATA_BATCH_MAX_BYTES, DATA_BATCH_MAX_DOCUMENTS, type DataBatch } from '@burrowly/shared';

/**
 * Packs documents into batches of one piece of memory. A document that would
 * pass the size limit starts a new batch, so a batch only passes it when it
 * is that one document. Bytes are copied: the documents may share a chunk.
 */
export class BatchPacker {
  private held: Uint8Array[] = [];
  private heldBytes = 0;

  constructor(
    private readonly maxDocuments = DATA_BATCH_MAX_DOCUMENTS,
    private readonly maxBytes = DATA_BATCH_MAX_BYTES,
  ) {}

  /** Adds a document, and returns the batches it closed: at most two. */
  add(document: Uint8Array): DataBatch[] {
    const closed: DataBatch[] = [];
    if (this.held.length > 0 && this.heldBytes + document.length > this.maxBytes) {
      closed.push(this.take());
    }
    this.held.push(document.slice());
    this.heldBytes += document.length;
    if (this.held.length >= this.maxDocuments || this.heldBytes >= this.maxBytes) {
      closed.push(this.take());
    }
    return closed;
  }

  /** What is left at the end, if anything. */
  flush(): DataBatch | undefined {
    return this.held.length > 0 ? this.take() : undefined;
  }

  private take(): DataBatch {
    const bytes = new Uint8Array(this.heldBytes);
    let at = 0;
    for (const document of this.held) {
      bytes.set(document, at);
      at += document.length;
    }
    const documents = this.held.length;
    this.held = [];
    this.heldBytes = 0;
    return { documents, bytes };
  }
}
