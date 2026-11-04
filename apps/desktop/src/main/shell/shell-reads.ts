// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { BSON, type AbstractCursor, type Document, type MongoClient } from 'mongodb';
import {
  fitsKind,
  mentionsWriteStage,
  parseCanonical,
  type BsonDocument,
  type BsonValue,
  type ValueKind,
} from '@burrowly/core';
import {
  SHELL_VALUE_MAX_LENGTH,
  type ShellCallError,
  type ShellCallReply,
  type ShellOperation,
} from '@burrowly/shared';
import { aggregateRead } from '../aggregate/read-pipeline';
import { numericCode, queryRejection, toBrowseError } from '../browse/browse-errors';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { UserFacingError } from '../ipc/user-facing-error';
import { QueryValueError, toDriverDocument, toDriverValue } from '../query/to-driver';
import { runReadCommand } from '../script/run-command';
import type { PasswordGate } from './password-gate';
import { checkShellCommand, shellComment } from './shell-commands';
import type { ShellSessions } from './shell-sessions';
import type { ShellStreams } from './shell-watch';
import {
  commandAsStatement,
  runPipelineWrite,
  runShellWrite,
  runStatement,
  runUserCommand,
  type ShellWriteContext,
} from './shell-writes';

/*
 * The shell's database calls, as main runs them: reads here, writes through
 * shell-writes.ts. Every operation is one of the fixed
 * kinds in the protocol, each with code written for it here: arguments are
 * Extended JSON parsed in main, options are checked against a list per
 * operation, every operation has a server time limit no longer than 30 s
 * and carries a comment naming its evaluation, and pipelines and commands go
 * through read-only checks: Script mode's for pipelines, the shell's command
 * table (shell-commands.ts) for commands. Nothing here writes, and nothing
 * is logged.
 *
 * Server cursors stay here, by id, so the shell holds no server state. A
 * cursor closes when it is read to the end, when the shell closes it, or when
 * the evaluation that opened it ends, unless it is the one `it` goes on with
 * (that one closes too when the evaluation was stopped).
 */

/** The longest any shell operation may run on the server; a user's own `maxTimeMS` may only lower it. */
export const SHELL_MAX_TIME_MS = 30_000;
/** Cursors open at once in one shell. */
export const SHELL_MAX_CURSORS = 32;
/** The most Extended JSON one batch of documents carries. */
const BATCH_BUDGET = SHELL_VALUE_MAX_LENGTH - 1024;

/** The operations that reach a server; the shell service answers the others itself. */
type ShellReadOperation = Exclude<ShellOperation, { op: 'use' | 'passwordPrompt' }>;

const canonical = (value: unknown): string => BSON.EJSON.stringify(value, { relaxed: false });

/** An error written for the shell's user; its message reaches the output, never the logs. */
class ShellCallFailure extends Error {}

const fail = (message: string): never => {
  throw new ShellCallFailure(message);
};

interface OpenCursor {
  cursor: AbstractCursor;
  evaluationId: string;
  /** A document read but too large for the last batch: the first of the next. */
  held?: string;
}

/** A shell's open server cursors. */
export class ShellCursors {
  private readonly open = new Map<string, OpenCursor>();
  private kept: string | undefined;

  constructor(private readonly newId: () => string = randomUUID) {}

  get size(): number {
    return this.open.size;
  }

  add(cursor: AbstractCursor, evaluationId: string): string {
    if (this.open.size >= SHELL_MAX_CURSORS) {
      void cursor.close().catch(() => undefined);
      fail(
        `A shell can have at most ${SHELL_MAX_CURSORS} cursors open. Read them to the end, or close() them.`,
      );
    }
    const id = this.newId();
    this.open.set(id, { cursor, evaluationId });
    return id;
  }

  get(id: string): OpenCursor {
    return (
      this.open.get(id) ??
      fail('This cursor is closed: cursors close when the input that opened them ends.')
    );
  }

  /** The cursor `it` goes on with; the one before it closes. */
  keep(id: string): void {
    if (this.kept !== undefined && this.kept !== id) this.close(this.kept);
    this.kept = id;
  }

  close(id: string): void {
    const open = this.open.get(id);
    if (!open) return;
    this.open.delete(id);
    if (this.kept === id) this.kept = undefined;
    void open.cursor.close().catch(() => undefined);
  }

  /** Closes the cursors an evaluation opened, apart from the one `it` goes on with. */
  endEvaluation(evaluationId: string): void {
    for (const [id, open] of this.open) {
      if (open.evaluationId === evaluationId && id !== this.kept) this.close(id);
    }
  }

  /** Closes every cursor an evaluation opened, the one `it` would go on with too: it was stopped. */
  closeEvaluation(evaluationId: string): void {
    for (const [id, open] of this.open) {
      if (open.evaluationId === evaluationId) this.close(id);
    }
  }

  closeAll(): void {
    for (const id of [...this.open.keys()]) this.close(id);
  }
}

export interface ShellReadContext {
  client: MongoClient;
  /** The connection is read-only: commands that write are refused before anything is sent. */
  readOnly: boolean;
  evaluationId: string;
  signal: AbortSignal;
  cursors: ShellCursors;
  /** How writes run; without it, a pipeline or command that writes is refused. */
  writes?: ShellWriteContext;
  /** The shell's change streams; without them, watch() is refused. */
  streams?: ShellStreams;
  /** The shell's sessions; without them, startSession() is refused. */
  sessions?: ShellSessions;
  /** Keeps reads of current operations from overlapping a command with a password. */
  passwordGate?: Pick<PasswordGate, 'readingOperations'>;
}

// Arguments

function parsed(text: string, what: string): BsonValue {
  try {
    return parseCanonical(text);
  } catch {
    return fail(`The ${what} could not be read.`);
  }
}

function documentArgument(text: string, what: string): BsonDocument {
  const value = parsed(text, what);
  return value.type === 'document' ? value : fail(`The ${what} must be a document.`);
}

function toDriver(value: BsonValue, what: string): unknown {
  try {
    return toDriverValue(value);
  } catch (error: unknown) {
    if (!(error instanceof QueryValueError)) throw error;
    return fail(`The ${what} holds a value the server cannot be sent (${error.valueType}).`);
  }
}

function driverDocument(value: BsonDocument, what: string): Document {
  try {
    return toDriverDocument(value);
  } catch (error: unknown) {
    if (!(error instanceof QueryValueError)) throw error;
    return fail(`The ${what} holds a value the server cannot be sent (${error.valueType}).`);
  }
}

/** The options each operation takes, by kind; `maxTimeMS` is handled for all. */
const FIND_OPTIONS: Readonly<Record<string, ValueKind>> = {
  projection: 'document',
  sort: 'sort',
  skip: 'count',
  limit: 'count',
  batchSize: 'count',
  hint: 'hint',
  collation: 'document',
  min: 'document',
  max: 'document',
  returnKey: 'boolean',
  showRecordId: 'boolean',
  allowDiskUse: 'boolean',
  readConcern: 'readConcern',
  let: 'document',
};
const AGGREGATE_OPTIONS: Readonly<Record<string, ValueKind>> = {
  allowDiskUse: 'boolean',
  batchSize: 'count',
  collation: 'document',
  hint: 'hint',
  let: 'document',
  readConcern: 'readConcern',
};
const COUNT_OPTIONS: Readonly<Record<string, ValueKind>> = {
  skip: 'count',
  limit: 'count',
  hint: 'hint',
  collation: 'document',
  readConcern: 'readConcern',
};
const DISTINCT_OPTIONS: Readonly<Record<string, ValueKind>> = {
  collation: 'document',
  readConcern: 'readConcern',
};

/**
 * Options checked against the operation's list. The time limit is never
 * above SHELL_MAX_TIME_MS, and the comment always names the evaluation (a
 * user's own is replaced), so Stop can find the operation on the server.
 */
function checkedOptions(
  text: string,
  allowed: Readonly<Record<string, ValueKind>>,
  method: string,
  evaluationId: string,
): Document {
  const options: Document = {};
  let maxTimeMS = SHELL_MAX_TIME_MS;
  for (const [name, value] of documentArgument(text, 'options').fields) {
    // The shell sets its own comment, which Stop finds the operation by.
    if (name === 'comment') continue;
    if (name === 'maxTimeMS') {
      if (!fitsKind('count', value)) fail(`${method}(): maxTimeMS must be a whole number.`);
      maxTimeMS = Math.min(SHELL_MAX_TIME_MS, Math.max(1, Number(toDriver(value, 'maxTimeMS'))));
      continue;
    }
    const kind = Object.hasOwn(allowed, name) ? allowed[name] : undefined;
    if (kind === undefined) fail(`${method}() does not take the option ${JSON.stringify(name)}.`);
    else if (!fitsKind(kind, value)) fail(`${method}(): the option ${name} is not valid.`);
    options[name] =
      name === 'readConcern' && value.type === 'string'
        ? { level: value.value }
        : value.type === 'document'
          ? driverDocument(value, name)
          : // The driver takes counts as plain numbers, not Int32 objects.
            value.type === 'int32' || value.type === 'int64' || value.type === 'double'
            ? Number(value.value)
            : toDriver(value, name);
  }
  return { ...options, maxTimeMS, comment: shellComment(evaluationId) };
}

// Replies

const ok = (ejson: string): ShellCallReply => ({ ok: true, ejson });

/** A count as the shell shows it: an Int32 when it fits, else an Int64. */
const countValue = (count: number): string =>
  count <= 2_147_483_647 ? `{"$numberInt":"${count}"}` : `{"$numberLong":"${count}"}`;

/** The next documents of a cursor, within the size budget; closes it once read to the end. */
async function batchOf(
  id: string,
  open: OpenCursor,
  size: number,
  context: ShellReadContext,
): Promise<ShellCallReply> {
  const documents: string[] = [];
  let length = 0;
  if (open.held !== undefined) {
    documents.push(open.held);
    length += open.held.length + 1;
    open.held = undefined;
  }
  const { cursor } = open;
  let exhausted = false;
  while (documents.length < size) {
    context.signal.throwIfAborted();
    const next: unknown = await cursor.next();
    if (next === null) {
      exhausted = true;
      break;
    }
    const text = canonical(next);
    if (length + text.length + 1 > BATCH_BUDGET) {
      if (documents.length === 0) fail('A document is too large for the shell to show.');
      open.held = text;
      break;
    }
    documents.push(text);
    length += text.length + 1;
  }
  if (!exhausted && open.held === undefined && cursor.bufferedCount() === 0 && cursor.closed) {
    exhausted = true;
  }
  if (exhausted) context.cursors.close(id);
  return ok(
    `{"cursorId":${exhausted ? 'null' : JSON.stringify(id)},"documents":[${documents.join(',')}]}`,
  );
}

// Operations

/** The work's result, or a rejection as soon as the signal aborts, whichever comes first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(new Error('Aborted.'));
    if (signal.aborted) aborted();
    signal.addEventListener('abort', aborted, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', aborted);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', aborted);
        reject(error instanceof Error ? error : new Error('The call failed.'));
      },
    );
  });
}

/**
 * Runs one read operation (anything but `use`) for the shell. Stop answers
 * at once, even while the server still works on an operation that takes no
 * signal, or on a cursor that outlives the input that opened it.
 */
export function runShellRead(
  operation: ShellReadOperation,
  context: ShellReadContext,
): Promise<ShellCallReply> {
  const work = () => read(operation, context);
  const { passwordGate } = context;
  const running =
    passwordGate && seesOperations(operation) ? passwordGate.readingOperations(work) : work();
  return untilAborted(running, context.signal);
}

function namesCurrentOps(value: BsonValue): boolean {
  if (value.type === 'array') return value.items.some(namesCurrentOps);
  if (value.type !== 'document') return false;
  return value.fields.some(
    ([key, field]) => key === 'currentOp' || key === '$currentOp' || namesCurrentOps(field),
  );
}

/** Whether a pipeline goes on to the write service, which takes the password gate itself. */
function writesPipeline(operation: ShellReadOperation, value: BsonValue): boolean {
  if (operation.op === 'aggregate') return mentionsWriteStage(value);
  if (value.type !== 'document' || value.fields[0]?.[0] !== 'aggregate') return false;
  return value.fields.some(([key, field]) => key === 'pipeline' && mentionsWriteStage(field));
}

/** Whether an operation can see current operations, and so what password-gate.ts is for. */
function seesOperations(operation: ShellReadOperation): boolean {
  const text =
    operation.op === 'aggregate'
      ? operation.pipeline
      : operation.op === 'runCommand'
        ? operation.command
        : undefined;
  if (text === undefined) return false;
  try {
    const value = parseCanonical(text);
    return namesCurrentOps(value) && !writesPipeline(operation, value);
  } catch {
    // It will not be sent: reading it fails the same way.
    return false;
  }
}

async function read(
  operation: ShellReadOperation,
  context: ShellReadContext,
): Promise<ShellCallReply> {
  const { client, evaluationId, signal, cursors } = context;
  const comment = shellComment(evaluationId);
  // The session an operation names, for the driver: `{ session }`, or nothing.
  const sessionId = 'session' in operation ? operation.session : undefined;
  const session =
    sessionId === undefined
      ? undefined
      : (context.sessions ?? fail('This shell has no sessions.')).get(sessionId);
  const inSession = session ? { session } : {};
  switch (operation.op) {
    case 'listDatabases': {
      const reply = await client
        .db('admin')
        .admin()
        .listDatabases({ nameOnly: false, authorizedDatabases: true, comment });
      return ok(canonical({ databases: reply.databases, totalSize: reply.totalSize }));
    }
    case 'listCollections': {
      const filter = driverDocument(documentArgument(operation.filter, 'filter'), 'filter');
      const infos = await client
        .db(operation.database)
        .listCollections(filter, {
          ...PRESERVE_TYPES,
          ...inSession,
          nameOnly: operation.nameOnly,
          authorizedCollections: true,
          maxTimeMS: SHELL_MAX_TIME_MS,
          comment,
        })
        .toArray();
      return ok(canonical(infos));
    }
    case 'listIndexes': {
      const indexes = await client
        .db(operation.database)
        .collection(operation.collection)
        .listIndexes({ ...PRESERVE_TYPES, ...inSession, maxTimeMS: SHELL_MAX_TIME_MS, comment })
        .toArray();
      return ok(canonical(indexes));
    }
    case 'find': {
      const filter = driverDocument(documentArgument(operation.filter, 'filter'), 'filter');
      const options = checkedOptions(operation.options, FIND_OPTIONS, 'find', evaluationId);
      const cursor = client
        .db(operation.database)
        .collection(operation.collection)
        .find(filter, { ...PRESERVE_TYPES, ...inSession, ...options });
      const id = cursors.add(cursor, evaluationId);
      if (operation.keep) cursors.keep(id);
      return batchOf(id, cursors.get(id), operation.batchSize, context);
    }
    case 'aggregate': {
      const pipeline = parsed(operation.pipeline, 'pipeline');
      if (pipeline.type !== 'array' || pipeline.items.some((stage) => stage.type !== 'document')) {
        return fail('aggregate() takes an array of stage documents.');
      }
      if (mentionsWriteStage(pipeline)) {
        if (session) fail('A pipeline that writes ($out or $merge) cannot run in a session.');
        if (!context.writes)
          return fail('This pipeline writes ($out or $merge), which this shell cannot do.');
        return runPipelineWrite(
          context.writes,
          operation.database,
          operation.collection,
          operation.pipeline,
          operation.options,
        );
      }
      const stages = pipeline.items.map((stage, index) =>
        driverDocument(stage as BsonDocument, `stage ${index + 1}`),
      );
      const options = checkedOptions(
        operation.options,
        AGGREGATE_OPTIONS,
        'aggregate',
        evaluationId,
      );
      const database = client.db(operation.database);
      const target =
        operation.collection === null ? database : database.collection(operation.collection);
      const cursor = aggregateRead(target, stages, { ...PRESERVE_TYPES, ...inSession, ...options });
      const id = cursors.add(cursor, evaluationId);
      if (operation.keep) cursors.keep(id);
      return batchOf(id, cursors.get(id), operation.batchSize, context);
    }
    case 'cursorMore': {
      if (operation.keep) cursors.keep(operation.cursorId);
      return batchOf(
        operation.cursorId,
        cursors.get(operation.cursorId),
        operation.batchSize,
        context,
      );
    }
    case 'cursorKeep':
      cursors.get(operation.cursorId);
      cursors.keep(operation.cursorId);
      return ok('null');
    case 'cursorClose':
      cursors.close(operation.cursorId);
      return ok('null');
    case 'count': {
      const filter = driverDocument(documentArgument(operation.filter, 'filter'), 'filter');
      const options = checkedOptions(
        operation.options,
        COUNT_OPTIONS,
        operation.method,
        evaluationId,
      );
      const collection = client.db(operation.database).collection(operation.collection);
      const estimate =
        operation.method === 'estimatedDocumentCount' ||
        (operation.method === 'count' &&
          Object.keys(filter).length === 0 &&
          options['skip'] === undefined &&
          options['limit'] === undefined);
      const count = estimate
        ? Number(
            (
              await client.db(operation.database).command(
                {
                  count: operation.collection,
                  maxTimeMS: options['maxTimeMS'] as number,
                  comment,
                },
                { signal, ...inSession },
              )
            )['n'] ?? 0,
          )
        : await collection.countDocuments(filter, { ...options, ...inSession, signal });
      return ok(countValue(count));
    }
    case 'distinct': {
      const filter = driverDocument(documentArgument(operation.filter, 'filter'), 'filter');
      const options = checkedOptions(operation.options, DISTINCT_OPTIONS, 'distinct', evaluationId);
      const reply = await client.db(operation.database).command(
        {
          distinct: operation.collection,
          key: operation.field,
          query: filter,
          ...options,
        },
        { ...PRESERVE_TYPES, ...inSession, signal },
      );
      const values: unknown = reply['values'];
      return ok(canonical(Array.isArray(values) ? values : []));
    }
    case 'sessionStart': {
      if (!context.sessions) return fail('This shell has no sessions.');
      return ok(JSON.stringify({ sessionId: context.sessions.start(client, operation.options) }));
    }
    case 'sessionEnd':
      context.sessions?.end(operation.session);
      return ok('null');
    case 'transaction': {
      if (!context.sessions) return fail('This shell has no sessions.');
      await context.sessions.transaction(operation.session, operation.action, operation.options);
      return ok('null');
    }
    case 'watchOpen':
      if (!context.streams) return fail('This shell cannot watch for changes.');
      return context.streams.start(operation, evaluationId);
    case 'watchNext':
      if (!context.streams) return fail('This shell cannot watch for changes.');
      return context.streams.next(operation.streamId, operation.wait, signal);
    case 'watchClose':
      context.streams?.close(operation.streamId);
      return ok('null');
    case 'write':
      if (!context.writes) return fail('This shell cannot write.');
      return runShellWrite(operation, context.writes, session);
    case 'runCommand': {
      // The shell's command table, checked by name and every field; nothing else is sent.
      const checked = checkShellCommand(parsed(operation.command, 'command'), {
        readOnly: context.readOnly,
        evaluationId,
        maxTimeMS: SHELL_MAX_TIME_MS,
      });
      if (checked.category === 'write') {
        if (!context.writes) return fail('This command writes, which this shell cannot do.');
        if (checked.user) {
          if (session) fail('User and role commands cannot run in a session.');
          return runUserCommand(context.writes, operation.database, checked);
        }
        if (checked.name === 'aggregate') {
          if (session) fail('A pipeline that writes ($out or $merge) cannot run in a session.');
          const command = JSON.parse(operation.command) as Record<string, unknown>;
          const target = command['aggregate'];
          return runPipelineWrite(
            context.writes,
            operation.database,
            typeof target === 'string' ? target : null,
            JSON.stringify(command['pipeline'] ?? []),
            '{}',
          );
        }
        const write = commandAsStatement(checked.name, operation.command, operation.database);
        return runStatement(
          context.writes,
          write.database,
          write.collection,
          write.statement,
          write.alwaysAsk,
          session,
        );
      }
      return ok(
        await runReadCommand(
          client.db(operation.database),
          checked.command,
          signal,
          checked.clean,
          session,
        ),
      );
    }
  }
}

/** Main's answer for a failed call: what the user may read, never logged. */
export function shellCallError(error: unknown, signal: AbortSignal): ShellCallError {
  if (signal.aborted) return { name: 'BurrowlyError', message: 'The input was stopped.' };
  if (error instanceof ShellCallFailure) return { name: 'BurrowlyError', message: error.message };
  if (error instanceof UserFacingError) return { name: 'BurrowlyError', message: error.message };
  const code = numericCode(error);
  const { codeName } = (error ?? {}) as { codeName?: unknown };
  const known = {
    ...(code !== undefined && { code }),
    ...(typeof codeName === 'string' && { codeName }),
  };
  const rejection = queryRejection(error);
  if (rejection) return { name: 'MongoServerError', message: rejection.message, ...known };
  const mapped = toBrowseError(error);
  const suffix = typeof codeName === 'string' ? ` (${codeName})` : '';
  return {
    name: code === undefined ? 'BurrowlyError' : 'MongoServerError',
    message: `${mapped.message}${suffix}`,
    ...known,
  };
}
