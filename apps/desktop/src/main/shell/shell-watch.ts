// SPDX-License-Identifier: GPL-3.0-or-later

import type { ShellCallReply, ShellOperation } from '@burrowly/shared';
import { UserFacingError } from '../ipc/user-facing-error';
import type { WatchService } from '../script/watch-service';
import { shellComment } from './shell-commands';
import { statementText } from './shell-writes';

/*
 * The shell's change streams. Each opens through WatchService, which checks
 * it as Script mode checks `watch(…)` (no pipeline that writes, its options
 * only) and bounds it (streams per connection, an hour of running, large
 * events shortened). The shell reads them an event at a time. A stream
 * closes when the input that opened it ends, like a cursor, and on Stop,
 * Restart, close and disconnect. Events are never logged.
 */

export type ShellWatchService = Pick<WatchService, 'openPulled' | 'nextPulled' | 'closePulled'>;

type WatchOpen = Extract<ShellOperation, { op: 'watchOpen' }>;

/** The options as given, with the shell's comment in place of a user's own. */
function withComment(options: string, evaluationId: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(options);
  } catch {
    throw new UserFacingError('INVALID_QUERY', 'The options of watch() could not be read.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new UserFacingError('INVALID_QUERY', 'The options of watch() must be a document.');
  }
  return JSON.stringify({ ...parsed, comment: shellComment(evaluationId) });
}

export class ShellStreams {
  /** Open streams, by id, with the input that opened each. */
  private readonly open = new Map<string, string>();

  constructor(
    private readonly watches: ShellWatchService,
    private readonly connectionId: string,
  ) {}

  get size(): number {
    return this.open.size;
  }

  async start(operation: WatchOpen, evaluationId: string): Promise<ShellCallReply> {
    const statement = statementText(operation.collection, 'watch', [
      operation.pipeline,
      withComment(operation.options, evaluationId),
    ]);
    const streamId = await this.watches.openPulled({
      connectionId: this.connectionId,
      database: operation.database,
      statement,
    });
    this.open.set(streamId, evaluationId);
    return { ok: true, ejson: JSON.stringify({ streamId }) };
  }

  async next(streamId: string, wait: boolean, signal: AbortSignal): Promise<ShellCallReply> {
    if (!this.open.has(streamId)) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This change stream is closed: streams close when the input that opened them ends.',
      );
    }
    const { event, ended } = await this.watches.nextPulled(streamId, { wait, signal });
    if (ended) this.open.delete(streamId);
    const endedText = ended ? `,"ended":${JSON.stringify(ended)}` : '';
    return { ok: true, ejson: `{"event":${event ?? 'null'}${endedText}}` };
  }

  close(streamId: string): void {
    if (!this.open.delete(streamId)) return;
    this.watches.closePulled(streamId);
  }

  /** Closes the streams an input opened. */
  endEvaluation(evaluationId: string): void {
    for (const [streamId, openedBy] of this.open) {
      if (openedBy === evaluationId) this.close(streamId);
    }
  }

  closeAll(): void {
    for (const streamId of [...this.open.keys()]) this.close(streamId);
  }
}
