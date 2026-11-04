// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import type { ClientSession, Document, MongoClient, TransactionOptions } from 'mongodb';
import { parseCanonical } from '@burrowly/core';
import { UserFacingError } from '../ipc/user-facing-error';
import { toDriverDocument } from '../query/to-driver';

/*
 * The shell's sessions, kept in main by id: `db.getMongo().startSession()`,
 * and the transactions run in them. A session lasts until `endSession()`,
 * Restart, the shell closing or its connection closing, unlike a cursor,
 * which ends with its input; a transaction left open is aborted by the
 * server after its own time limit. Operations name their session by id, and
 * reads and writes pass it to the driver: writes still go through
 * WriteService, with its checks.
 */

/** Sessions one shell may hold at once. */
export const SHELL_MAX_SESSIONS = 8;
/** How long a commit may wait for its write concern. */
const MAX_COMMIT_TIME_MS = 30_000;

const invalid = (message: string): never => {
  throw new UserFacingError('INVALID_QUERY', message);
};

/** Options as the prelude sent them, as a document the driver takes. */
function optionsDocument(text: string, method: string): Document {
  let document: Document;
  try {
    const value = parseCanonical(text);
    document =
      value.type === 'document'
        ? toDriverDocument(value)
        : invalid(`${method}() takes options as a document.`);
  } catch (error: unknown) {
    if (error instanceof UserFacingError) throw error;
    return invalid(`The options of ${method}() could not be read.`);
  }
  return document;
}

/** Only the fields named, each of the kind its check accepts. */
function onlyFields(
  document: Document,
  method: string,
  checks: Record<string, (value: unknown) => boolean>,
): void {
  for (const [name, value] of Object.entries(document)) {
    const check = Object.hasOwn(checks, name) ? checks[name] : undefined;
    if (!check) invalid(`${method}() does not take the option ${JSON.stringify(name)}.`);
    else if (!check(value)) invalid(`${method}(): the option ${name} is not valid.`);
  }
}

const isNumber = (value: unknown): boolean =>
  Number.isFinite(Number(value)) && typeof value !== 'boolean';
const isPlain = (value: unknown): value is Document =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function transactionOptions(text: string): TransactionOptions {
  const document = optionsDocument(text, 'startTransaction');
  onlyFields(document, 'startTransaction', {
    readConcern: (value) =>
      isPlain(value) && typeof value['level'] === 'string' && Object.keys(value).length === 1,
    writeConcern: (value) =>
      isPlain(value) &&
      Object.entries(value).every(([key, field]) =>
        key === 'w'
          ? typeof field === 'string' || isNumber(field)
          : key === 'j'
            ? typeof field === 'boolean'
            : key === 'wtimeout' && isNumber(field),
      ),
    maxCommitTimeMS: isNumber,
  });
  const options: TransactionOptions = {
    maxCommitTimeMS: Math.min(
      MAX_COMMIT_TIME_MS,
      Number(document['maxCommitTimeMS'] ?? MAX_COMMIT_TIME_MS),
    ),
  };
  const readConcern = document['readConcern'] as { level: string } | undefined;
  if (readConcern) options.readConcern = { level: readConcern.level as never };
  const writeConcern = document['writeConcern'] as Document | undefined;
  if (writeConcern) {
    const { w, j, wtimeout } = writeConcern;
    options.writeConcern = {
      ...(w !== undefined && { w: typeof w === 'string' ? (w as 'majority') : Number(w) }),
      ...(j !== undefined && { journal: j as boolean }),
      ...(wtimeout !== undefined && { wtimeoutMS: Number(wtimeout) }),
    };
  }
  return options;
}

export class ShellSessions {
  private readonly open = new Map<string, ClientSession>();

  constructor(private readonly newId: () => string = randomUUID) {}

  get size(): number {
    return this.open.size;
  }

  start(client: MongoClient, optionsText: string): string {
    const options = optionsDocument(optionsText, 'startSession');
    onlyFields(options, 'startSession', {
      causalConsistency: (value) => typeof value === 'boolean',
    });
    if (this.open.size >= SHELL_MAX_SESSIONS) {
      invalid(
        `A shell can have at most ${SHELL_MAX_SESSIONS} sessions. End one with endSession() first.`,
      );
    }
    const id = this.newId();
    this.open.set(
      id,
      client.startSession({
        ...(options['causalConsistency'] !== undefined && {
          causalConsistency: options['causalConsistency'] as boolean,
        }),
      }),
    );
    return id;
  }

  get(id: string): ClientSession {
    return (
      this.open.get(id) ??
      invalid(
        'This session has ended: sessions end with endSession(), Restart, or when the shell closes.',
      )
    );
  }

  /** Starts, commits or aborts the session's transaction. */
  async transaction(
    id: string,
    action: 'start' | 'commit' | 'abort',
    optionsText: string,
  ): Promise<void> {
    const session = this.get(id);
    switch (action) {
      case 'start':
        session.startTransaction(transactionOptions(optionsText));
        return;
      case 'commit':
        await session.commitTransaction();
        return;
      case 'abort':
        await session.abortTransaction();
        return;
    }
  }

  end(id: string): void {
    const session = this.open.get(id);
    if (!session) return;
    this.open.delete(id);
    // Ending a session aborts its open transaction.
    void session.endSession().catch(() => undefined);
  }

  closeAll(): void {
    for (const id of [...this.open.keys()]) this.end(id);
  }
}
