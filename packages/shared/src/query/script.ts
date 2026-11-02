// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH } from './query';

/** The most items a list result may hold; its size budget usually stops it first. */
export const SCRIPT_LIST_MAX_ITEMS = 1_000_000;

/**
 * Runs one Script-mode statement that is not a plain find, such as
 * `db.users.countDocuments({ … })`. The statement crosses as text; main
 * parses it again and maps it to one fixed read. Cancel it with
 * `browse:cancel`.
 */
export const ScriptRunRequestSchema = z.strictObject({
  requestId: RequestIdSchema,
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  /**
   * The tab's collection: what a statement without one (`find(…)`) reads,
   * and where a statement on the database (`db.stats()`) is kept in history.
   */
  collection: CollectionNameSchema,
  statement: z.string().min(1).max(QUERY_TEXT_MAX_LENGTH),
  /** Keep the statement in history once it has run (unless the connection does not remember history). */
  recordHistory: z.boolean().optional(),
});
export type ScriptRunRequest = z.infer<typeof ScriptRunRequestSchema>;

/** How much an explain says: the plan, its execution, or every plan's execution. */
export const explainVerbosities = ['queryPlanner', 'executionStats', 'allPlansExecution'] as const;
export type ExplainVerbosity = (typeof explainVerbosities)[number];

/** Notes main adds to a result, such as a method that ran as its modern equivalent. */
export const scriptNoticeCodes = ['countIsDeprecated'] as const;
export type ScriptNoticeCode = (typeof scriptNoticeCodes)[number];

const notices = z.array(z.enum(scriptNoticeCodes)).max(scriptNoticeCodes.length);

/**
 * What a statement returned, in the shape its result tab shows. Every
 * value and document is canonical Extended JSON, so every BSON type
 * survives the trip.
 */
export const ScriptRunResponseSchema = z.discriminatedUnion('kind', [
  /** One value, such as a count: `{ "$numberInt": "5" }`. */
  z.object({ kind: z.literal('value'), value: z.string(), notices }),
  /** One document, or null when there is none (`findOne` matching nothing). */
  z.object({ kind: z.literal('document'), document: z.string().nullable(), notices }),
  z.object({
    kind: z.literal('documents'),
    documents: z.array(z.string()).max(SCRIPT_LIST_MAX_ITEMS),
    /** The list stopped at its size budget; more followed. */
    truncated: z.boolean(),
    notices,
  }),
  /** A list of values, such as `distinct`'s. */
  z.object({
    kind: z.literal('values'),
    values: z.array(z.string()).max(SCRIPT_LIST_MAX_ITEMS),
    truncated: z.boolean(),
    notices,
  }),
  /** What the server says it would do (or did, with execution statistics): its explain output. */
  z.object({
    kind: z.literal('explain'),
    plan: z.string(),
    verbosity: z.enum(explainVerbosities),
    notices,
  }),
]);
export type ScriptRunResponse = z.infer<typeof ScriptRunResponseSchema>;
