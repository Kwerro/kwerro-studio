// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH } from './query';

/** How many events a live list keeps; older ones are dropped and counted. */
export const WATCH_MAX_EVENTS = 1_000;
/** How much a live list keeps, in characters of Extended JSON; older events go first. */
export const WATCH_MAX_CHARACTERS = 32 * 1024 * 1024;
/** An event larger than this is sent as a short form: what changed, not the whole document. */
export const WATCH_EVENT_MAX_CHARACTERS = 1024 * 1024;
/** Change streams open at once on one connection. */
export const WATCH_MAX_STREAMS = 4;
/** A stream stops by itself after this long; Restart opens it again. */
export const WATCH_MAX_DURATION_MS = 60 * 60 * 1000;

/**
 * Opens a change stream from a Script-mode `watch(…)` or `db.watch(…)`.
 * Main parses the statement again; events arrive as `script:watch-events`
 * until `script:watch-stop`, the time limit, an error or a disconnect.
 */
export const WatchStartRequestSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  /** The tab's collection: what a bare `watch()` reads, and where `db.watch()` is kept in history. */
  collection: CollectionNameSchema,
  statement: z.string().min(1).max(QUERY_TEXT_MAX_LENGTH),
  /** Keep the statement in history once the stream is open. */
  recordHistory: z.boolean().optional(),
});
export type WatchStartRequest = z.infer<typeof WatchStartRequestSchema>;

export const WatchStartResponseSchema = z.object({ streamId: z.uuid() });
export type WatchStartResponse = z.infer<typeof WatchStartResponseSchema>;

export const WatchStopRequestSchema = z.strictObject({ streamId: z.uuid() });
export type WatchStopRequest = z.infer<typeof WatchStopRequestSchema>;

export const WatchStopResponseSchema = z.object({ stopped: z.boolean() });
export type WatchStopResponse = z.infer<typeof WatchStopResponseSchema>;

/** Why a stream ended. */
export const watchEndings = [
  /** Stop was pressed, its tab or result closed, or the window reloaded. */
  'stopped',
  /** It ran for the longest a stream may. */
  'timeLimit',
  /** The collection or database it watched was dropped or renamed. */
  'invalidated',
  /** The connection closed. */
  'disconnected',
  /** The server or the network failed; `message` says how. */
  'failed',
] as const;
export type WatchEnding = (typeof watchEndings)[number];

/**
 * Events of one stream, sent in batches (at most every 250 ms, at most
 * 4 MB each). An event too large to send whole has `shortened` set and
 * holds only what changed and where.
 */
export const WatchEventsSchema = z.object({
  streamId: z.uuid(),
  events: z.array(z.object({ event: z.string(), shortened: z.boolean() })).max(WATCH_MAX_EVENTS),
  /** Events main dropped since the last batch, because they came faster than they could be sent. */
  dropped: z.number().int().nonnegative(),
  ended: z
    .object({ reason: z.enum(watchEndings), message: z.string().max(500).optional() })
    .optional(),
});
export type WatchEvents = z.infer<typeof WatchEventsSchema>;
