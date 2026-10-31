// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import type { Document } from 'mongodb';
import type { BsonDocument, BsonValue } from '@burrowly/core';

/** Where a change was made. */
export interface ChangePlace {
  connectionId: string;
  database: string;
  collection: string;
}

/**
 * How to take back one single-document change. Each kind keeps what undo
 * needs and nothing more: the versions before and after an edit, the
 * inserted document, or the deleted one.
 */
export type UndoAction =
  | { kind: 'update'; id: BsonValue; before: BsonDocument; after: BsonDocument }
  | { kind: 'idChange'; id: BsonValue; newId: BsonValue; before: BsonDocument; after: BsonDocument }
  | { kind: 'insert'; id: BsonValue; document: BsonDocument }
  /** The deleted document as the server returned it, ready to insert again. */
  | { kind: 'delete'; id: BsonValue; document: Document };

export type UndoEntry = ChangePlace &
  UndoAction & {
    undoId: string;
    /** When the change was made, in ms. */
    at: number;
    /** Roughly how much memory the entry holds, in bytes. */
    size: number;
  };

export interface UndoJournalOptions {
  maxEntries?: number;
  maxBytes?: number;
  now?: () => number;
}

const MAX_ENTRIES = 100;
const MAX_BYTES = 32 * 1024 * 1024;

/**
 * The session's single-document changes that can still be undone. Kept in
 * memory only, never on disk: entries hold document contents. The oldest
 * go first past 100 entries or 32 MB; a connection's entries go when it
 * disconnects or is deleted.
 */
export class UndoJournal {
  private entries: UndoEntry[] = [];

  constructor(private readonly options: UndoJournalOptions = {}) {}

  /** Records a change; returns its undo id. */
  add(place: ChangePlace, action: UndoAction, size: number): string {
    const undoId = randomUUID();
    const at = (this.options.now ?? Date.now)();
    this.entries.push({ ...place, ...action, undoId, at, size });
    const maxEntries = this.options.maxEntries ?? MAX_ENTRIES;
    const maxBytes = this.options.maxBytes ?? MAX_BYTES;
    let bytes = this.entries.reduce((sum, entry) => sum + entry.size, 0);
    while (this.entries.length > maxEntries || (bytes > maxBytes && this.entries.length > 1)) {
      const dropped = this.entries.shift();
      bytes -= dropped?.size ?? 0;
    }
    return undoId;
  }

  get(undoId: string): UndoEntry | undefined {
    return this.entries.find((entry) => entry.undoId === undoId);
  }

  remove(undoId: string): void {
    this.entries = this.entries.filter((entry) => entry.undoId !== undoId);
  }

  /** A connection's changes, newest first. */
  list(connectionId: string): UndoEntry[] {
    return this.entries.filter((entry) => entry.connectionId === connectionId).reverse();
  }

  forget(connectionId: string): void {
    this.entries = this.entries.filter((entry) => entry.connectionId !== connectionId);
  }
}
