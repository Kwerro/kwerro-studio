// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import {
  shellDatabaseWrites,
  type PipelineWritePreviewResponse,
  type ScriptWritePreviewResponse,
  type ScriptWriteRunResponse,
  type ShellCallReply,
  type ShellConfirmRequest,
  type ShellConfirmedUserCommand,
  type ShellOperation,
  type ShellWriteMethod,
} from '@burrowly/shared';
import type { WriteService } from '../edit/write-service';
import { UserFacingError } from '../ipc/user-facing-error';
import type { PasswordGate } from './password-gate';
import { passwordIdOf, type CheckedShellCommand } from './shell-commands';

/*
 * The shell's writes. Each is written out as a Script-mode statement, with
 * every argument as canonical Extended JSON (which Script mode reads with
 * every BSON type kept), and run through WriteService exactly as a Script
 * write is: its parser checks the arguments and options, its preview says
 * what the write does, and its run keeps the 6.5 time limits, partial-result
 * messages and refusal of read-only connections.
 *
 * Destructive writes (policy A) wait for the user: those the preview asks
 * to confirm by name (a drop, a write reaching every document, a rename
 * over an existing collection, a pipeline replacing one), and dropping
 * every index. Cancel stops the input there. Every other write runs at
 * once, as in mongosh. Nothing here is logged.
 *
 * User and role commands have no Script statement: they are sent as the
 * command table checked them, through WriteService. They ask by the rules
 * in the table: dropping by name, taking access away with a yes. A password
 * replaces its id in the command as the last step, and only here.
 */

export type ConfirmAnswer = { confirmed: false } | { confirmed: true; confirmation?: string };

export interface ShellWriteContext {
  connectionId: string;
  writes: Pick<
    WriteService,
    'scriptPreview' | 'scriptRun' | 'pipelinePreview' | 'pipelineRun' | 'cancel' | 'userCommand'
  >;
  /** Asks the user about a destructive write; resolves unconfirmed if the input ends first. */
  confirm: (write: ShellConfirmRequest['write']) => Promise<ConfirmAnswer>;
  /** Stops the input: a cancelled write ends it, as Cancel promises. */
  stopInput: () => void;
  /** The password an id stands for, once: it is gone from the shell afterwards. */
  takePassword: (id: string) => string | undefined;
  passwordGate: Pick<PasswordGate, 'sendingPassword'>;
  signal: AbortSignal;
}

type WriteOperation = Extract<ShellOperation, { op: 'write' }>;

const CANCELLED =
  'The write was cancelled, so the input stopped there. What ran before it stays done.';

/** A write the shell cannot run as given; its message is for the user. */
class WriteFailure extends UserFacingError {
  constructor(message: string) {
    super('INVALID_QUERY', message);
  }
}

/** A number from canonical Extended JSON (`{ "$numberInt": "1" }`), or from plain JSON. */
function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  if (typeof value !== 'object' || value === null) return undefined;
  const [text] = Object.values(value as Record<string, unknown>);
  return typeof text === 'string' ? Number(text) : undefined;
}

const ok = (ejson: string): ShellCallReply => ({ ok: true, ejson });

/** One argument as JSON text: parsed and written again, so it is exactly one value and nothing else. */
function argumentText(ejson: string): string {
  try {
    return JSON.stringify(JSON.parse(ejson));
  } catch {
    throw new WriteFailure('An argument of the write could not be read.');
  }
}

/** A write as a Script-mode statement, which main parses again like any other. */
export function statementText(
  collection: string | null,
  method: ShellWriteMethod | 'watch',
  args: readonly string[],
): string {
  const call = `${method}(${args.map(argumentText).join(', ')})`;
  return collection === null
    ? `db.${call}`
    : `db.getCollection(${JSON.stringify(collection)}).${call}`;
}

/** Whether a call drops every index but `_id`: `dropIndexes()`, or `"*"`. */
function dropsEveryIndex(method: ShellWriteMethod, args: readonly string[]): boolean {
  if (method !== 'dropIndex' && method !== 'dropIndexes') return false;
  const [index] = args;
  return (
    (method === 'dropIndexes' && index === undefined) ||
    (index !== undefined && argumentText(index) === '"*"')
  );
}

const int = (count: number | undefined): string => `{"$numberInt":"${count ?? 0}"}`;
const OK = `{"ok":${int(1)}}`;

/** What a write returns in the shell, as mongosh shapes it. */
export function shellWriteResult(response: ScriptWriteRunResponse): string {
  const { counts, ids, returned, indexes, report, profiling, target } = response;
  switch (response.operation) {
    case 'insertOne':
      return `{"acknowledged":true,"insertedId":${ids[0] ?? 'null'}}`;
    case 'insertMany':
      return `{"acknowledged":true,"insertedIds":{${ids.map((id, index) => `"${index}":${id}`).join(',')}}}`;
    case 'updateOne':
    case 'updateMany':
    case 'replaceOne':
      return `{"acknowledged":true,"insertedId":${counts.upserted ? (ids[0] ?? 'null') : 'null'},"matchedCount":${int(counts.matched)},"modifiedCount":${int(counts.modified)},"upsertedCount":${int(counts.upserted)}}`;
    case 'deleteOne':
    case 'deleteMany':
      return `{"acknowledged":true,"deletedCount":${int(counts.deleted)}}`;
    case 'findOneAndUpdate':
    case 'findOneAndReplace':
    case 'findOneAndDelete':
      return returned?.document ?? 'null';
    case 'bulkWrite':
      return `{"acknowledged":true,"insertedCount":${int(counts.inserted)},"matchedCount":${int(counts.matched)},"modifiedCount":${int(counts.modified)},"deletedCount":${int(counts.deleted)},"upsertedCount":${int(counts.upserted)}}`;
    case 'createIndex':
      return JSON.stringify(indexes?.[0]?.name ?? null);
    case 'createIndexes':
      return JSON.stringify((indexes ?? []).map(({ name }) => name));
    case 'createSearchIndex':
      return JSON.stringify(indexes?.[0]?.name ?? null);
    case 'validate':
      return report?.document ?? OK;
    case 'drop':
      return 'true';
    case 'db.setProfilingLevel':
      return `{"was":${profiling?.was === null || profiling === undefined ? 'null' : int(profiling.was)},"ok":${int(1)}}`;
    case 'db.dropDatabase':
      return `{"ok":${int(1)},"dropped":${JSON.stringify(target.database)}}`;
    default:
      return OK;
  }
}

/** Waits for the write to run, cancelling it on the server if the input stops meanwhile. */
async function whileRunning<T>(
  context: ShellWriteContext,
  run: (requestId: string) => Promise<T>,
): Promise<T> {
  const requestId = randomUUID();
  const stop = () => void context.writes.cancel(requestId).catch(() => undefined);
  context.signal.addEventListener('abort', stop, { once: true });
  try {
    return await run(requestId);
  } finally {
    context.signal.removeEventListener('abort', stop);
  }
}

async function confirmed(
  context: ShellWriteContext,
  write: ShellConfirmRequest['write'],
): Promise<ConfirmAnswer> {
  const answer = await context.confirm(write);
  if (!answer.confirmed) {
    context.stopInput();
    throw new WriteFailure(CANCELLED);
  }
  return answer;
}

/** Runs a write method. */
export async function runShellWrite(
  operation: WriteOperation,
  context: ShellWriteContext,
  session?: ClientSession,
): Promise<ShellCallReply> {
  const { database, collection, method, args } = operation;
  const onDatabase = (shellDatabaseWrites as readonly string[]).includes(method);
  if (onDatabase !== (collection === null)) {
    throw new WriteFailure(
      `${method} is not a ${collection === null ? 'database' : 'collection'} method.`,
    );
  }
  return runStatement(
    context,
    database,
    collection,
    statementText(collection, method, args),
    dropsEveryIndex(method, args),
    session,
  );
}

/** Previews a statement, asks first if it is destructive, and runs it. */
export async function runStatement(
  context: ShellWriteContext,
  database: string,
  collection: string | null,
  statement: string,
  alwaysAsk = false,
  /** The session it runs in, and its transaction if one is open. */
  session?: ClientSession,
): Promise<ShellCallReply> {
  const { previewId, ...preview }: ScriptWritePreviewResponse = await context.writes.scriptPreview({
    connectionId: context.connectionId,
    database,
    // A database method has no collection; the field only names a bare method's.
    collection: collection ?? 'shell',
    statement,
  });
  context.signal.throwIfAborted();
  let confirmation: string | undefined;
  if (alwaysAsk || preview.confirm.by === 'name') {
    const answer = await confirmed(context, { kind: 'script', preview });
    if (answer.confirmed) confirmation = answer.confirmation;
  }
  const { response } = await whileRunning(context, (requestId) =>
    context.writes.scriptRun(
      {
        previewId,
        requestId,
        ...(confirmation !== undefined && { confirmation }),
      },
      session,
    ),
  );
  return ok(shellWriteResult(response));
}

/** Runs an aggregate that writes ($out, $merge); one that replaces a collection waits for the user. */
export async function runPipelineWrite(
  context: ShellWriteContext,
  database: string,
  collection: string | null,
  pipeline: string,
  options: string,
): Promise<ShellCallReply> {
  const call = `aggregate(${argumentText(pipeline)}, ${argumentText(options)})`;
  const script =
    collection === null ? `db.${call}` : `db.getCollection(${JSON.stringify(collection)}).${call}`;
  const { previewId, ...preview }: PipelineWritePreviewResponse =
    await context.writes.pipelinePreview({
      connectionId: context.connectionId,
      database,
      collection: collection ?? 'shell',
      pipeline: '[]',
      script,
    });
  context.signal.throwIfAborted();
  let confirmation: string | undefined;
  if (preview.replaces) {
    const answer = await confirmed(context, { kind: 'pipeline', preview });
    if (answer.confirmed) confirmation = answer.confirmation;
  }
  await whileRunning(context, (requestId) =>
    context.writes.pipelineRun({
      previewId,
      requestId,
      ...(confirmation !== undefined && { confirmation }),
    }),
  );
  // As in mongosh, an aggregate that writes returns no documents.
  return ok('{"cursorId":null,"documents":[]}');
}

/** Runs a user or role command, once it is confirmed if it asks. */
export async function runUserCommand(
  context: ShellWriteContext,
  database: string,
  { name, command, user }: CheckedShellCommand,
): Promise<ShellCallReply> {
  if (user?.asks) {
    const target = String(command[name]);
    const answer = await confirmed(context, {
      kind: 'user',
      // The commands that ask are those the table lists as asking.
      operation: name as ShellConfirmedUserCommand,
      name: target,
      database,
      by: user.asks,
    });
    if (user.asks === 'name' && answer.confirmed && answer.confirmation !== target) {
      throw new WriteFailure(`Type the name, ${target}, to confirm.`);
    }
  }
  const send = (sent: typeof command) =>
    context.writes.userCommand(context.connectionId, database, name, sent);
  const id = passwordIdOf(command);
  if (id === undefined) {
    await send(command);
    return ok(OK);
  }
  const pwd = context.takePassword(id);
  if (pwd === undefined) {
    throw new WriteFailure(
      'A password from passwordPrompt() works once, in the input that asked for it. Ask again.',
    );
  }
  await context.passwordGate.sendingPassword(() => send({ ...command, pwd }));
  return ok(OK);
}

/** A field of a command document, as JSON text, or undefined. */
function field(command: Record<string, unknown>, name: string): string | undefined {
  return Object.hasOwn(command, name) ? JSON.stringify(command[name]) : undefined;
}

/** Fields of a command, without those named, as an options document's JSON. */
function rest(command: Record<string, unknown>, ...names: string[]): string {
  const options: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(command)) {
    if (!names.includes(key) && key !== 'comment' && key !== 'maxTimeMS') options[key] = value;
  }
  return JSON.stringify(options);
}

const isUpdateText = (value: unknown): boolean =>
  Array.isArray(value) ||
  (typeof value === 'object' &&
    value !== null &&
    Object.keys(value).some((key) => key.startsWith('$')));

const unsupported = (name: string, method: string): never => {
  throw new WriteFailure(`The shell runs ${name} only in its simple form. Use ${method} instead.`);
};

/**
 * A write command from `db.runCommand`, as the write method that does the
 * same: insert → insertMany, update and delete → bulkWrite, create →
 * createCollection or createView, and so on. Its name is one the command
 * table listed as a write; the read-only check came first.
 */
export function commandAsStatement(
  name: string,
  ejson: string,
  database: string,
): { database: string; collection: string | null; statement: string; alwaysAsk: boolean } {
  const command = JSON.parse(ejson) as Record<string, unknown>;
  const target = command[name];
  const collectionOf = (): string =>
    typeof target === 'string' && target !== '' ? target : unsupported(name, `db.${name}`);
  const on = (method: string, ...args: Array<string | undefined>) => {
    const used = args.filter((arg): arg is string => arg !== undefined);
    return `db.getCollection(${JSON.stringify(collectionOf())}).${method}(${used.join(', ')})`;
  };
  const statement = (
    text: string,
    collection: string | null = collectionOf(),
    alwaysAsk = false,
  ) => ({
    database,
    collection,
    statement: text,
    alwaysAsk,
  });
  switch (name) {
    case 'insert':
      return statement(
        on('insertMany', field(command, 'documents') ?? '[]', rest(command, name, 'documents')),
      );
    case 'update':
    case 'delete': {
      const list = command[name === 'update' ? 'updates' : 'deletes'];
      if (!Array.isArray(list))
        return unsupported(name, `${name === 'update' ? 'updateMany' : 'deleteMany'}()`);
      const operations = list.map((entry: Record<string, unknown>) => {
        const { q, u, limit, multi, ...more } = entry;
        if (name === 'delete') {
          return {
            [numberOf(limit) === 1 ? 'deleteOne' : 'deleteMany']: { filter: q ?? {}, ...more },
          };
        }
        const many = JSON.stringify(multi) === 'true';
        return isUpdateText(u)
          ? { [many ? 'updateMany' : 'updateOne']: { filter: q ?? {}, update: u, ...more } }
          : { replaceOne: { filter: q ?? {}, replacement: u, ...more } };
      });
      return statement(
        on('bulkWrite', JSON.stringify(operations), rest(command, name, 'updates', 'deletes')),
      );
    }
    case 'findAndModify':
    case 'findandmodify':
      return statement(on('findAndModify', rest(command, name)));
    case 'create': {
      const viewOn = field(command, 'viewOn');
      const createName = JSON.stringify(collectionOf());
      return viewOn
        ? statement(
            `db.createView(${createName}, ${viewOn}, ${field(command, 'pipeline') ?? '[]'}, ${rest(command, name, 'viewOn', 'pipeline')})`,
            null,
          )
        : statement(`db.createCollection(${createName}, ${rest(command, name)})`, null);
    }
    case 'drop':
      return statement(on('drop'));
    case 'dropDatabase':
      return statement('db.dropDatabase()', null);
    case 'createIndexes': {
      const indexes = command['indexes'];
      if (!Array.isArray(indexes) || indexes.length !== 1) {
        return unsupported(name, 'createIndex() for each index');
      }
      const { key, ...options } = indexes[0] as Record<string, unknown>;
      return statement(on('createIndex', JSON.stringify(key), JSON.stringify(options)));
    }
    case 'dropIndexes': {
      const index = field(command, 'index') ?? '"*"';
      return statement(on('dropIndexes', index), collectionOf(), index === '"*"');
    }
    case 'renameCollection': {
      // { renameCollection: "db.from", to: "db.to" }, run on admin, within one database.
      const from = typeof target === 'string' ? target : '';
      const to = typeof command['to'] === 'string' ? command['to'] : '';
      const [fromDb, ...fromRest] = from.split('.');
      const [toDb, ...toRest] = to.split('.');
      if (!fromDb || fromDb !== toDb || fromRest.length === 0 || toRest.length === 0) {
        return unsupported(name, 'renameCollection() within one database');
      }
      const dropTarget = field(command, 'dropTarget');
      return {
        database: fromDb,
        collection: fromRest.join('.'),
        statement: `db.getCollection(${JSON.stringify(fromRest.join('.'))}).renameCollection(${JSON.stringify(toRest.join('.'))}${dropTarget ? `, ${dropTarget}` : ''})`,
        alwaysAsk: false,
      };
    }
    case 'collMod': {
      const index = command['index'] as Record<string, unknown> | undefined;
      const extra = Object.keys(command).filter(
        (key) => ![name, 'index', 'comment', 'maxTimeMS'].includes(key),
      );
      if (!index || extra.length > 0 || typeof index['hidden'] !== 'boolean') {
        return unsupported(name, 'hideIndex() or unhideIndex()');
      }
      const which = JSON.stringify(index['name'] ?? index['keyPattern']);
      return statement(on(index['hidden'] ? 'hideIndex' : 'unhideIndex', which));
    }
    case 'profile':
      return statement(
        `db.setProfilingLevel(${JSON.stringify(target)}, ${rest(command, name)})`,
        null,
      );
    case 'killOp':
      return statement(`db.killOp(${field(command, 'op') ?? 'null'})`, null);
    case 'validate':
      return statement(on('validate', rest(command, name)));
    case 'createSearchIndexes': {
      const indexes = command['indexes'];
      if (!Array.isArray(indexes) || indexes.length !== 1) {
        return unsupported(name, 'createSearchIndex() for each index');
      }
      return statement(on('createSearchIndex', JSON.stringify(indexes[0])));
    }
    case 'updateSearchIndex':
      return statement(
        on('updateSearchIndex', field(command, 'name'), field(command, 'definition')),
      );
    case 'dropSearchIndex':
      return statement(on('dropSearchIndex', field(command, 'name')));
    default:
      return unsupported(name, 'its method');
  }
}
