// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/*
 * The messages between main and a shell host (the utility process that runs
 * user JavaScript in QuickJS). Main treats the host as untrusted, like the
 * renderer: every message it receives is checked against these schemas, and
 * one that does not fit ends the host.
 */

/** The longest printed line a host may send; the prelude cuts longer ones. */
export const SHELL_PRINT_MAX_LENGTH = 1024 * 1024;
/** The longest result a host may send: Extended JSON or text. */
export const SHELL_VALUE_MAX_LENGTH = 16 * 1024 * 1024;
/** Printed output kept per evaluation; past either limit the oldest lines are dropped and counted. */
export const SHELL_PRINT_MAX_LINES = 10_000;
export const SHELL_PRINT_MAX_BYTES = 8 * 1024 * 1024;
/** The longest input main sends for evaluation. */
export const SHELL_CODE_MAX_LENGTH = 1024 * 1024;
/** The most global names an `inspect` answer lists. */
export const SHELL_GLOBALS_MAX = 2_000;
const ShellGlobalNameSchema = z.string().min(1).max(200);
/** The most documents one cursor call reads. */
export const SHELL_BATCH_MAX_SIZE = 1_000;
/** Database calls of one evaluation waiting for main at once (after `await`, several can). */
export const SHELL_CALLS_MAX_PENDING = 16;
const SHELL_CALL_ERROR_MAX_LENGTH = 64 * 1024;

const EvaluationIdSchema = z.uuid();

/** Kept here rather than imported, so the shell host's bundle stays small. */
const DatabaseSchema = z.string().min(1).max(64);
const CollectionSchema = z.string().min(1).max(255);
/** A value or document the prelude wrote as canonical Extended JSON. */
const EjsonSchema = z.string().max(SHELL_VALUE_MAX_LENGTH);
const BatchSizeSchema = z.number().int().min(1).max(SHELL_BATCH_MAX_SIZE);
/** A session main keeps for the shell, by id: the operation runs in it (and its transaction). */
const SessionIdSchema = z.uuid();

/** Collection methods that write, as the shell sends them; main runs each through WriteService. */
export const shellCollectionWrites = [
  'insertOne',
  'insertMany',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'bulkWrite',
  'insert',
  'update',
  'remove',
  'save',
  'findAndModify',
  'createIndex',
  'createIndexes',
  'dropIndex',
  'dropIndexes',
  'hideIndex',
  'unhideIndex',
  'createSearchIndex',
  'updateSearchIndex',
  'dropSearchIndex',
  'renameCollection',
  'validate',
  'drop',
] as const;
/** Database methods that write. */
export const shellDatabaseWrites = [
  'createCollection',
  'createView',
  'setProfilingLevel',
  'killOp',
  'dropDatabase',
] as const;
export type ShellWriteMethod =
  (typeof shellCollectionWrites)[number] | (typeof shellDatabaseWrites)[number];

/** How a user command's `pwd` names a password from `passwordPrompt()`: `{ <field>: id }`. */
export const SHELL_PASSWORD_FIELD = '$burrowlyPassword';

/**
 * What the prelude asks main to do: the shell's only way to reach a server.
 * A fixed list; main runs each kind with code written for it, and never
 * looks anything up by a name the shell sends.
 *
 * Cursors live in main, by id. `keep` marks the cursor whose documents are
 * shown, which `it` goes on with: it stays open after its evaluation ends.
 */
export const ShellOperationSchema = z.discriminatedUnion('op', [
  /** `use`: the shell's database from now on. */
  z.strictObject({ op: z.literal('use'), database: DatabaseSchema }),
  /**
   * `passwordPrompt()`: main asks in a window of its own, keeps the password,
   * and answers with an id that stands for it. The password never comes here.
   */
  z.strictObject({ op: z.literal('passwordPrompt') }),
  z.strictObject({ op: z.literal('listDatabases') }),
  z.strictObject({
    op: z.literal('listCollections'),
    session: SessionIdSchema.optional(),
    database: DatabaseSchema,
    filter: EjsonSchema,
    nameOnly: z.boolean(),
  }),
  z.strictObject({
    op: z.literal('find'),
    session: SessionIdSchema.optional(),
    database: DatabaseSchema,
    collection: CollectionSchema,
    filter: EjsonSchema,
    /** Cursor options: projection, sort, skip, limit, hint, collation, … */
    options: EjsonSchema,
    batchSize: BatchSizeSchema,
    keep: z.boolean(),
  }),
  z.strictObject({
    op: z.literal('aggregate'),
    session: SessionIdSchema.optional(),
    database: DatabaseSchema,
    /** Null for `db.aggregate`, on the database itself. */
    collection: CollectionSchema.nullable(),
    pipeline: EjsonSchema,
    options: EjsonSchema,
    batchSize: BatchSizeSchema,
    keep: z.boolean(),
  }),
  z.strictObject({
    op: z.literal('cursorMore'),
    cursorId: z.uuid(),
    batchSize: BatchSizeSchema,
    keep: z.boolean(),
  }),
  /** Marks a cursor as the one `it` goes on with, when no read was needed to show it. */
  z.strictObject({ op: z.literal('cursorKeep'), cursorId: z.uuid() }),
  z.strictObject({ op: z.literal('cursorClose'), cursorId: z.uuid() }),
  z.strictObject({
    op: z.literal('count'),
    session: SessionIdSchema.optional(),
    database: DatabaseSchema,
    collection: CollectionSchema,
    method: z.enum(['countDocuments', 'estimatedDocumentCount', 'count']),
    filter: EjsonSchema,
    options: EjsonSchema,
  }),
  z.strictObject({
    op: z.literal('distinct'),
    session: SessionIdSchema.optional(),
    database: DatabaseSchema,
    collection: CollectionSchema,
    field: z.string().min(1).max(1024),
    filter: EjsonSchema,
    options: EjsonSchema,
  }),
  z.strictObject({
    op: z.literal('listIndexes'),
    session: SessionIdSchema.optional(),
    database: DatabaseSchema,
    collection: CollectionSchema,
  }),
  /**
   * A write method, with its arguments as the user gave them. Main checks
   * them as Script mode checks a statement, and runs the write through
   * WriteService; destructive ones wait for the user to confirm.
   */
  z.strictObject({
    op: z.literal('write'),
    session: SessionIdSchema.optional(),
    database: DatabaseSchema,
    /** Null for a database method. */
    collection: CollectionSchema.nullable(),
    method: z.enum([...shellCollectionWrites, ...shellDatabaseWrites]),
    args: z.array(EjsonSchema).max(4),
  }),
  /**
   * `watch()` on a collection, or on the database when `collection` is null:
   * a change stream main keeps by id, checked as Script mode checks `watch`.
   */
  z.strictObject({
    op: z.literal('watchOpen'),
    database: DatabaseSchema,
    collection: CollectionSchema.nullable(),
    pipeline: EjsonSchema,
    options: EjsonSchema,
  }),
  /** The stream's next event; `wait` waits for one (`next`), else none is null (`tryNext`). */
  z.strictObject({ op: z.literal('watchNext'), streamId: z.uuid(), wait: z.boolean() }),
  z.strictObject({ op: z.literal('watchClose'), streamId: z.uuid() }),
  /** `db.getMongo().startSession(options)`: a session main keeps until `endSession`. */
  z.strictObject({ op: z.literal('sessionStart'), options: EjsonSchema }),
  z.strictObject({ op: z.literal('sessionEnd'), session: SessionIdSchema }),
  z.strictObject({
    op: z.literal('transaction'),
    session: SessionIdSchema,
    action: z.enum(['start', 'commit', 'abort']),
    /** For `start`: the transaction's read and write concerns. */
    options: EjsonSchema,
  }),
  /** `db.runCommand`, `db.adminCommand` and the helpers built on them; main checks each command. */
  z.strictObject({
    op: z.literal('runCommand'),
    session: SessionIdSchema.optional(),
    database: DatabaseSchema,
    command: EjsonSchema,
  }),
]);
export type ShellOperation = z.infer<typeof ShellOperationSchema>;
export type ShellOperationName = ShellOperation['op'];

export const ShellCallErrorSchema = z.strictObject({
  /** `MongoServerError` for a server's refusal, `BurrowlyError` for Burrowly's own. */
  name: z.string().max(200),
  message: z.string().max(SHELL_CALL_ERROR_MAX_LENGTH),
  /** The server's error code and its name, when the server refused. */
  code: z.number().int().optional(),
  codeName: z.string().max(200).optional(),
});
export type ShellCallError = z.infer<typeof ShellCallErrorSchema>;

/** Main's answer to a call: canonical Extended JSON of one document, or why it failed. */
export const ShellCallReplySchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), ejson: EjsonSchema }),
  z.strictObject({ ok: z.literal(false), error: ShellCallErrorSchema }),
]);
export type ShellCallReply = z.infer<typeof ShellCallReplySchema>;

export const ShellErrorSchema = z.strictObject({
  /** The error's name, such as `TypeError`, or `Uncaught` for a thrown non-error value. */
  name: z.string().max(200),
  message: z.string().max(SHELL_PRINT_MAX_LENGTH),
  /** Where in the input it happened, counted from 1, when known. */
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
});
export type ShellError = z.infer<typeof ShellErrorSchema>;

/** Why an evaluation stopped before it finished. */
export const shellStopReasons = ['stop', 'timeLimit', 'memory'] as const;
export type ShellStopReason = (typeof shellStopReasons)[number];

/**
 * How a value is shown. Data (documents, arrays, scalars, BSON values) comes as
 * canonical Extended JSON, so every BSON type is kept; anything else
 * (functions, maps, cycles, or data too large to send) comes as text.
 */
export const shellDataShapes = ['document', 'documents', 'value'] as const;
export type ShellDataShape = (typeof shellDataShapes)[number];

/** Kept here rather than imported from core, so the shell host's bundle stays small. */
export const shellExplainVerbosities = [
  'queryPlanner',
  'executionStats',
  'allPlansExecution',
] as const;

export const ShellDisplaySchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('data'),
    /** `document`: one plain object; `documents`: an array of them; `value`: any other data. */
    shape: z.enum(shellDataShapes),
    ejson: z.string().max(SHELL_VALUE_MAX_LENGTH),
    /** For `documents` over the size limit: how many are shown, of how many. */
    cutShort: z
      .strictObject({
        shown: z.number().int().nonnegative(),
        total: z.number().int().positive(),
      })
      .optional(),
    /** For a cursor's documents: it has more, which `it` shows. */
    more: z.boolean().optional(),
    /** For a `document` that is a plan from `explain`: shown in the plan view. */
    explain: z.enum(shellExplainVerbosities).optional(),
  }),
  z.strictObject({ type: z.literal('text'), text: z.string().max(SHELL_VALUE_MAX_LENGTH) }),
]);
export type ShellDisplay = z.infer<typeof ShellDisplaySchema>;

export const ShellOutcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('value'), display: ShellDisplaySchema }),
  /** The input finished with no value to show (`undefined`, a declaration). */
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('error'), error: ShellErrorSchema }),
  z.strictObject({
    kind: z.literal('stopped'),
    reason: z.enum(shellStopReasons),
    /** The shell started again, so its variables are gone (after running out of memory). */
    restarted: z.boolean(),
  }),
]);
export type ShellOutcome = z.infer<typeof ShellOutcomeSchema>;

/**
 * Notices about how an input ran. `localDeclarations`: the input used
 * top-level `await`, so it ran as an async function and its declarations
 * stay in that input.
 */
export const shellNotices = ['localDeclarations'] as const;
export type ShellNotice = (typeof shellNotices)[number];

export const ShellHostMessageSchema = z.discriminatedUnion('type', [
  /** The engine is loaded and the shell can evaluate. */
  z.strictObject({ type: z.literal('ready') }),
  /** Printed lines, in batches; `dropped` counts lines left out of this batch to stay in budget. */
  z.strictObject({
    type: z.literal('print'),
    evaluationId: EvaluationIdSchema,
    lines: z
      .array(z.string().max(SHELL_PRINT_MAX_LENGTH))
      .max(SHELL_PRINT_MAX_LINES)
      .refine(
        (lines) => lines.reduce((total, line) => total + line.length, 0) <= SHELL_PRINT_MAX_BYTES,
      ),
    dropped: z.number().int().nonnegative(),
  }),
  z.strictObject({
    type: z.literal('result'),
    evaluationId: EvaluationIdSchema,
    outcome: ShellOutcomeSchema,
    notice: z.enum(shellNotices).optional(),
  }),
  /**
   * A database call. The envelope must fit; the operation is checked on its
   * own, and one that does not fit is answered with an error (it holds what
   * the user typed), not treated as a broken host.
   */
  z.strictObject({
    type: z.literal('call'),
    evaluationId: EvaluationIdSchema,
    callId: z.number().int().nonnegative(),
    operation: z.unknown(),
  }),
  /** The answer to `inspect`. */
  z.strictObject({
    type: z.literal('inspected'),
    requestId: z.number().int().nonnegative(),
    names: z.array(ShellGlobalNameSchema).max(SHELL_GLOBALS_MAX),
    syntaxError: ShellErrorSchema.optional(),
  }),
]);
export type ShellHostMessage = z.infer<typeof ShellHostMessageSchema>;

export const ShellHostRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('evaluate'),
    evaluationId: EvaluationIdSchema,
    code: z.string().max(SHELL_CODE_MAX_LENGTH),
    timeLimitMs: z.number().int().positive(),
    /** The shell's database, which `db` starts at. */
    database: DatabaseSchema,
  }),
  z.strictObject({ type: z.literal('stop'), evaluationId: EvaluationIdSchema }),
  /**
   * For the editor, between evaluations: the shell's global names and, with
   * `code`, whether it compiles. Nothing is run; a host that is evaluating
   * answers with no names.
   */
  z.strictObject({
    type: z.literal('inspect'),
    requestId: z.number().int().nonnegative(),
    code: z.string().max(SHELL_CODE_MAX_LENGTH).optional(),
  }),
  z.strictObject({
    type: z.literal('reply'),
    evaluationId: EvaluationIdSchema,
    callId: z.number().int().nonnegative(),
    reply: ShellCallReplySchema,
  }),
]);
export type ShellHostRequest = z.infer<typeof ShellHostRequestSchema>;
