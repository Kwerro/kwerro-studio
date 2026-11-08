// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';

/** The kinds `$currentOp` gives operations (`op`); `none` is an idle connection or a system task. */
export const operationKinds = [
  'query',
  'getmore',
  'command',
  'insert',
  'update',
  'remove',
  'killcursors',
  'none',
] as const;
export type OperationKind = (typeof operationKinds)[number];

/** At most this many operations are listed; the response says when there were more. */
export const MAX_OPERATIONS = 1_000;
/** A command's text is cut at this many characters. */
export const MAX_COMMAND_TEXT = 16_384;

/** An operation's id: a number on mongod, `shard:number` through mongos. */
export const OperationIdSchema = z.union([
  z.number().int().nonnegative(),
  z.string().min(1).max(300),
]);
export type OperationId = z.infer<typeof OperationIdSchema>;

export const CurrentOpsFilterSchema = z.strictObject({
  /** A database (`shop`) or a collection (`shop.orders`). */
  namespace: z.string().min(1).max(255).optional(),
  kinds: z.array(z.enum(operationKinds)).max(operationKinds.length).optional(),
  /** Only operations running at least this many seconds. */
  minSeconds: z.number().int().min(0).max(86_400).optional(),
  /** Only the signed-in user's own operations. */
  mine: z.boolean().optional(),
  /** Idle connections and sessions too. */
  idle: z.boolean().optional(),
  /** Only index builds on this collection. */
  indexBuildsOn: z
    .strictObject({ database: DatabaseNameSchema, collection: CollectionNameSchema })
    .optional(),
});
export type CurrentOpsFilter = z.infer<typeof CurrentOpsFilterSchema>;

/**
 * Operations running on the server, through `$currentOp`. Read only, and
 * never at the same time as a command holding a password (see the password
 * gate in main). Cancel with `browse:cancel`.
 */
export const CurrentOpsRequestSchema = z.strictObject({
  requestId: RequestIdSchema,
  connectionId: z.uuid(),
  filter: CurrentOpsFilterSchema,
});
export type CurrentOpsRequest = z.infer<typeof CurrentOpsRequestSchema>;

export const OperationSchema = z.object({
  opid: OperationIdSchema,
  /** The shard it runs on, through mongos. */
  shard: z.string().max(300).optional(),
  kind: z.string().max(64),
  namespace: z.string().max(400).optional(),
  /** The server's description: `conn123`, or a system task's name. */
  description: z.string().max(300).optional(),
  active: z.boolean(),
  /** How long it has run, in milliseconds. */
  runningMs: z.number().nonnegative().optional(),
  client: z.string().max(300).optional(),
  appName: z.string().max(300).optional(),
  /** Who runs it, as `user@db`. */
  users: z.array(z.string().max(300)).max(32),
  /** Whether the signed-in user runs it (or the server has no users). */
  mine: z.boolean(),
  /** Started by this app: a Burrowly comment or app name. */
  burrowly: z.boolean(),
  /** A server task with no client: killing it is rarely wise. */
  internal: z.boolean(),
  commandName: z.string().max(200).optional(),
  /** The command as canonical Extended JSON, values included; cut at MAX_COMMAND_TEXT. */
  command: z
    .string()
    .max(MAX_COMMAND_TEXT + 1)
    .optional(),
  commandCut: z.boolean().optional(),
  /** The command was left out: it holds a password (a user command), so none of it is sent. */
  commandHidden: z.literal('password').optional(),
  planSummary: z.string().max(2_000).optional(),
  message: z.string().max(2_000).optional(),
  progress: z
    .object({ done: z.number().nonnegative(), total: z.number().nonnegative() })
    .optional(),
  waitingForLock: z.boolean(),
  killPending: z.boolean(),
});
export type Operation = z.infer<typeof OperationSchema>;

export const CurrentOpsResponseSchema = z.object({
  operations: z.array(OperationSchema).max(MAX_OPERATIONS),
  /** `own` when the user may not see others' operations, and only theirs are listed. */
  scope: z.enum(['all', 'own']),
  /** More operations matched than are listed. */
  truncated: z.boolean(),
  at: z.iso.datetime(),
});
export type CurrentOpsResponse = z.infer<typeof CurrentOpsResponseSchema>;

/**
 * Ends one operation with `killOp`, refused on read-only connections. Main
 * reads it again first and refuses when it has ended or is no longer what
 * the user saw: its kind and namespace must match.
 */
export const KillOpRequestSchema = z.strictObject({
  connectionId: z.uuid(),
  opid: OperationIdSchema,
  expected: z.strictObject({
    kind: z.string().max(64),
    namespace: z.string().max(400).nullable(),
  }),
});
export type KillOpRequest = z.infer<typeof KillOpRequestSchema>;

export const KillOpResponseSchema = z.object({ killed: z.literal(true) });
export type KillOpResponse = z.infer<typeof KillOpResponseSchema>;
