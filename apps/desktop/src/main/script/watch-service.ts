// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { BSON, type ChangeStream, type Document } from 'mongodb';
import { mentionsWriteStage, type ScriptStatement } from '@burrowly/core';
import {
  WATCH_EVENT_MAX_CHARACTERS,
  WATCH_MAX_DURATION_MS,
  WATCH_MAX_EVENTS,
  WATCH_MAX_STREAMS,
  type IpcParsedRequest,
  type WatchEnding,
  type WatchEvents,
  type WatchStartResponse,
  type WatchStopResponse,
} from '@burrowly/shared';
import { driverStages, pipelineStages } from '../aggregate/read-pipeline';
import {
  loggableErrorCode,
  numericCode,
  queryRejection,
  toBrowseError,
} from '../browse/browse-errors';
import { PRESERVE_TYPES } from '../browse/browse-service';
import type { ConnectionService } from '../connections/connection-service';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { optionsOf, parsedStatement } from './script-values';

/*
 * Change streams from Script mode (`watch(…)`, `db.watch(…)`): a live list
 * of events, pushed to the renderer in batches. Each stream is bounded: at
 * most WATCH_MAX_STREAMS per connection, a server-side wait per batch, a
 * total running time, a cap on events waiting to be sent (the oldest are
 * dropped and counted), and events too large to send whole are shortened.
 * A stream closes its cursor on Stop, on its tab or result closing (the
 * renderer stops it), on reload, on disconnect, and at its time limit.
 * The shell's streams are pulled instead: it reads an event at a time with
 * `next` or `tryNext`, under the same checks and limits.
 * This is the one place a pipeline not written out in the code is passed
 * to `.watch()` (an ESLint rule keeps it so). Events are never logged.
 */

/** How long the server waits for new events before answering a batch request. */
const MAX_AWAIT_TIME_MS = 1_000;
/** How often waiting events are sent. */
const BATCH_INTERVAL_MS = 250;
/** Characters of events sent in one batch (at least one event). */
const BATCH_CHARACTERS = 4 * 1024 * 1024;
/** The server's code for a change stream on a standalone server. */
const NOT_A_REPLICA_SET = 40573;

/** Options of `watch(…)`, each read in its fixed way. */
const WATCH_OPTIONS = [
  'fullDocument',
  'fullDocumentBeforeChange',
  'resumeAfter',
  'startAfter',
  'startAtOperationTime',
  'collation',
  'showExpandedEvents',
  'comment',
  'batchSize',
] as const;

/** Fields kept in the short form of an event too large to send whole. */
const SHORT_FIELDS = ['_id', 'operationType', 'ns', 'to', 'documentKey', 'clusterTime', 'wallTime'];

export interface WatchServiceOptions {
  sessions: Pick<ConnectionService, 'client'>;
  logger: Logger;
  /** Pushes a batch to the renderer. */
  send: (events: WatchEvents) => void;
  /** How long a stream may run; an hour by default. */
  maxDurationMs?: number;
  batchIntervalMs?: number;
  /** How many events may wait to be sent before the oldest are dropped. */
  maxPending?: number;
}

interface Stream {
  id: string;
  connectionId: string;
  change: ChangeStream;
  pending: WatchEvents['events'];
  dropped: number;
  received: number;
  ended: boolean;
  flushTimer: NodeJS.Timeout;
  deadline: NodeJS.Timeout;
}

/** A stream the shell reads from, an event at a time. */
interface PulledStream {
  id: string;
  connectionId: string;
  change: ChangeStream;
  /** Events read from the server, not yet asked for. */
  waiting: Document[];
  ended: { reason: WatchEnding; message?: string } | undefined;
  received: number;
  deadline: NodeJS.Timeout;
}

/** An event as Extended JSON; one too large to send whole keeps only its main fields. */
function eventText(change: Document): { event: string; shortened: boolean } {
  const event = BSON.EJSON.stringify(change, { relaxed: false });
  if (event.length <= WATCH_EVENT_MAX_CHARACTERS) return { event, shortened: false };
  const short: Document = {};
  for (const field of SHORT_FIELDS) {
    const value: unknown = change[field];
    if (value !== undefined) short[field] = value;
  }
  return { event: BSON.EJSON.stringify(short, { relaxed: false }), shortened: true };
}

/** Why a change stream could not open or failed, with the server's words where it helps. */
export function toWatchError(error: unknown): UserFacingError {
  if (numericCode(error) === NOT_A_REPLICA_SET) {
    return new UserFacingError(
      'INVALID_QUERY',
      'Change streams need a replica set or a sharded cluster; this server is standalone.',
    );
  }
  return queryRejection(error) ?? toBrowseError(error);
}

/** Errors that mean the connection itself went away. */
function isClosed(error: unknown): boolean {
  const name = error instanceof Error ? error.name : '';
  return (
    name === 'MongoClientClosedError' ||
    name === 'MongoTopologyClosedError' ||
    name === 'MongoNotConnectedError'
  );
}

export class WatchService {
  private readonly streams = new Map<string, Stream>();
  private readonly pulled = new Map<string, PulledStream>();

  constructor(private readonly options: WatchServiceOptions) {}

  /** Opens a stream; resolves once the server has opened it, else rejects with why. */
  async start(request: IpcParsedRequest<'script:watch-start'>): Promise<WatchStartResponse> {
    const { statement, change, first } = await this.open(
      request.connectionId,
      request.database,
      request.statement,
      request.collection,
    );
    const id = randomUUID();
    const stream: Stream = {
      id,
      connectionId: request.connectionId,
      change,
      pending: [],
      dropped: 0,
      received: 0,
      ended: false,
      flushTimer: setInterval(
        () => this.flush(stream),
        this.options.batchIntervalMs ?? BATCH_INTERVAL_MS,
      ),
      deadline: setTimeout(
        () => this.end(stream, 'timeLimit'),
        this.options.maxDurationMs ?? WATCH_MAX_DURATION_MS,
      ),
    };
    stream.flushTimer.unref();
    stream.deadline.unref();
    this.streams.set(id, stream);
    this.options.logger.info('watch.started', {
      operation: statement.operation,
      open: this.openOn(request.connectionId),
    });
    if (first) this.receive(stream, first);
    void this.pump(stream);
    return { streamId: id };
  }

  /**
   * Opens a stream the shell reads from, an event at a time, rather than one
   * whose events are pushed. Same checks and limits; resolves with its id.
   */
  async openPulled(request: {
    connectionId: string;
    database: string;
    statement: string;
  }): Promise<string> {
    const { change, first } = await this.open(
      request.connectionId,
      request.database,
      request.statement,
      '',
    );
    const id = randomUUID();
    const stream: PulledStream = {
      id,
      connectionId: request.connectionId,
      change,
      waiting: first ? [first] : [],
      ended: undefined,
      received: first ? 1 : 0,
      deadline: setTimeout(
        () => this.endPulled(stream, 'timeLimit'),
        this.options.maxDurationMs ?? WATCH_MAX_DURATION_MS,
      ),
    };
    stream.deadline.unref();
    this.pulled.set(id, stream);
    this.options.logger.info('watch.started', {
      operation: 'shell',
      open: this.openOn(request.connectionId),
    });
    return id;
  }

  /**
   * The next event of a pulled stream as Extended JSON (shortened when too
   * large), or null. With `wait`, asks the server until an event arrives, the
   * stream ends, or the signal aborts; each request waits up to a second.
   */
  async nextPulled(
    streamId: string,
    { wait, signal }: { wait: boolean; signal: AbortSignal },
  ): Promise<{ event: string | null; ended?: { reason: WatchEnding; message?: string } }> {
    const stream = this.pulled.get(streamId);
    if (!stream) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This change stream is closed: streams close when the input that opened them ends.',
      );
    }
    for (;;) {
      const waiting = stream.waiting.shift();
      if (waiting) {
        if (waiting['operationType'] === 'invalidate') this.endPulled(stream, 'invalidated');
        return { event: eventText(waiting).event };
      }
      if (stream.ended) return { event: null, ended: stream.ended };
      signal.throwIfAborted();
      let next: Document | null;
      try {
        next = await stream.change.tryNext();
      } catch (error: unknown) {
        if (stream.ended) continue;
        if (isClosed(error)) this.endPulled(stream, 'disconnected');
        else this.endPulled(stream, 'failed', toWatchError(error).message);
        continue;
      }
      if (next) {
        stream.received += 1;
        stream.waiting.push(next);
      } else if (!wait) {
        return { event: null };
      }
    }
  }

  /** Closes a pulled stream; false when it had already ended. */
  closePulled(streamId: string): boolean {
    const stream = this.pulled.get(streamId);
    if (!stream) return false;
    this.endPulled(stream, 'stopped');
    return true;
  }

  /** Checks a watch statement and opens its stream, reading the first event, if any. */
  private async open(
    connectionId: string,
    database: string,
    statementText: string,
    collection: string,
  ): Promise<{ statement: ScriptStatement; change: ChangeStream; first: Document | null }> {
    const statement = parsedStatement(statementText);
    if (statement.operation !== 'watch' && statement.operation !== 'db.watch') {
      throw new UserFacingError('INVALID_QUERY', 'This statement does not watch for changes.');
    }
    if (this.openOn(connectionId) >= WATCH_MAX_STREAMS) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        `At most ${WATCH_MAX_STREAMS} change streams can be open on a connection. Stop one first.`,
      );
    }
    const client = this.options.sessions.client(connectionId);
    if (!client) throw new UserFacingError('NOT_CONNECTED', 'Connect to this connection first.');

    const pipelineText = statement.args.pipeline?.text ?? '[]';
    const stages = pipelineStages(pipelineText);
    if (stages.some(mentionsWriteStage)) {
      throw new UserFacingError('INVALID_QUERY', 'A change stream’s pipeline cannot write.');
    }
    const db = client.db(database);
    const target =
      statement.operation === 'db.watch'
        ? db
        : db.collection(statement.collection?.name ?? collection);
    const change = target.watch(driverStages(stages), {
      ...PRESERVE_TYPES,
      ...optionsOf(statement, WATCH_OPTIONS),
      maxAwaitTimeMS: MAX_AWAIT_TIME_MS,
    });

    // The server opens the stream on the first request for events; failures show here.
    try {
      return { statement, change, first: await change.tryNext() };
    } catch (error: unknown) {
      await change.close().catch(() => undefined);
      const userError = toWatchError(error);
      this.options.logger.info('watch.refused', {
        code: userError.code,
        cause: loggableErrorCode(error),
      });
      throw userError;
    }
  }

  /** Streams open on a connection, of either kind. */
  private openOn(connectionId: string): number {
    return [...this.streams.values(), ...this.pulled.values()].filter(
      (stream) => stream.connectionId === connectionId,
    ).length;
  }

  private endPulled(stream: PulledStream, reason: WatchEnding, message?: string): void {
    if (stream.ended) return;
    stream.ended = { reason, ...(message && { message: message.slice(0, 500) }) };
    clearTimeout(stream.deadline);
    this.pulled.delete(stream.id);
    void stream.change.close().catch(() => undefined);
    this.options.logger.info('watch.ended', { reason, events: stream.received });
  }

  /** Stops a stream; false when it had already ended. */
  stop(streamId: string): WatchStopResponse {
    const stream = this.streams.get(streamId);
    if (!stream) return { stopped: false };
    this.end(stream, 'stopped');
    return { stopped: true };
  }

  /** How many change streams are open now. */
  openStreams(): number {
    return this.streams.size + this.pulled.size;
  }

  /** Stops every stream: the renderer reloaded or closed, or the app quits. */
  stopAll(): void {
    for (const stream of [...this.streams.values()]) this.end(stream, 'stopped');
    for (const stream of [...this.pulled.values()]) this.endPulled(stream, 'stopped');
  }

  /** Ends the streams of a connection that closed. */
  forgetConnection(connectionId: string): void {
    for (const stream of [...this.streams.values()]) {
      if (stream.connectionId === connectionId) this.end(stream, 'disconnected');
    }
    for (const stream of [...this.pulled.values()]) {
      if (stream.connectionId === connectionId) this.endPulled(stream, 'disconnected');
    }
  }

  /** How many streams are open, of either kind, for tests. */
  get openCount(): number {
    return this.streams.size + this.pulled.size;
  }

  /** Reads events until the stream ends; each request waits on the server for up to a second. */
  private async pump(stream: Stream): Promise<void> {
    while (!stream.ended) {
      let next: Document | null;
      try {
        next = await stream.change.tryNext();
      } catch (error: unknown) {
        if (stream.ended) return;
        if (isClosed(error)) {
          this.end(stream, 'disconnected');
        } else {
          const userError = toWatchError(error);
          this.options.logger.warn('watch.failed', {
            code: userError.code,
            cause: loggableErrorCode(error),
          });
          this.end(stream, 'failed', userError.message);
        }
        return;
      }
      if (stream.ended) return;
      if (next) {
        this.receive(stream, next);
        if (next['operationType'] === 'invalidate') {
          this.end(stream, 'invalidated');
          return;
        }
      }
    }
  }

  /** Queues an event; the oldest waiting events are dropped past the cap. */
  private receive(stream: Stream, change: Document): void {
    stream.received += 1;
    stream.pending.push(eventText(change));
    const cap = this.options.maxPending ?? WATCH_MAX_EVENTS;
    while (stream.pending.length > cap) {
      stream.pending.shift();
      stream.dropped += 1;
    }
  }

  /** Sends one batch of waiting events, if there is anything to say. */
  private flush(stream: Stream, ended?: WatchEvents['ended']): void {
    if (stream.pending.length === 0 && stream.dropped === 0 && !ended) return;
    const events: WatchEvents['events'] = [];
    let characters = 0;
    while (stream.pending.length > 0) {
      const next = stream.pending[0];
      if (!next || (events.length > 0 && characters + next.event.length > BATCH_CHARACTERS)) break;
      events.push(next);
      characters += next.event.length;
      stream.pending.shift();
    }
    // The ending goes with the last batch only.
    const last = stream.pending.length === 0;
    this.options.send({
      streamId: stream.id,
      events,
      dropped: stream.dropped,
      ...(ended && last && { ended }),
    });
    stream.dropped = 0;
    if (ended && !last) this.flush(stream, ended);
  }

  private end(stream: Stream, reason: WatchEnding, message?: string): void {
    if (stream.ended) return;
    stream.ended = true;
    clearInterval(stream.flushTimer);
    clearTimeout(stream.deadline);
    this.streams.delete(stream.id);
    this.flush(stream, { reason, ...(message && { message: message.slice(0, 500) }) });
    void stream.change.close().catch(() => undefined);
    this.options.logger.info('watch.ended', { reason, events: stream.received });
  }
}
