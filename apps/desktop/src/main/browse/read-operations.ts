// SPDX-License-Identifier: GPL-3.0-or-later

import type { MongoClient } from 'mongodb';
import type { CancelResponse } from '@burrowly/shared';
import type { ConnectionService } from '../connections/connection-service';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { loggableErrorCode, toBrowseError } from './browse-errors';

export interface ReadOperationsOptions {
  sessions: Pick<ConnectionService, 'client'>;
  logger: Logger;
}

/**
 * Runs reads against open connections and keeps the cancellable ones by the
 * renderer's request id. Shared by every service that reads documents, so
 * `browse:cancel` stops any of them.
 */
export class ReadOperations {
  private readonly running = new Map<string, AbortController>();

  constructor(private readonly options: ReadOperationsOptions) {}

  /**
   * Runs a read with the connection's live client. With a request id the
   * operation is registered (synchronously, so a cancel sent right after
   * the request finds it) and can be aborted through `cancel`.
   */
  async run<T>(
    operation: string,
    connectionId: string,
    work: (client: MongoClient, signal: AbortSignal) => Promise<T>,
    requestId?: string,
  ): Promise<T> {
    const controller = new AbortController();
    if (requestId) {
      if (this.running.has(requestId)) {
        throw new UserFacingError('INVALID_REQUEST', 'This request is already running.');
      }
      this.running.set(requestId, controller);
    }
    try {
      const client = this.options.sessions.client(connectionId);
      if (!client) {
        throw new UserFacingError('NOT_CONNECTED', 'Connect to this connection first.');
      }
      controller.signal.throwIfAborted();
      return await work(client, controller.signal);
    } catch (error: unknown) {
      const userError = controller.signal.aborted
        ? new UserFacingError('CANCELLED', 'The operation was cancelled.')
        : toBrowseError(error);
      const fields = { operation, code: userError.code, cause: loggableErrorCode(error) };
      const { logger } = this.options;
      if (userError.code === 'CANCELLED') logger.debug('browse.cancelled', fields);
      else if (userError.code === 'INVALID_QUERY') logger.info('browse.invalid_query', fields);
      else logger.warn('browse.failed', fields);
      throw userError;
    } finally {
      if (requestId && this.running.get(requestId) === controller) this.running.delete(requestId);
    }
  }

  /** Aborts a running operation; false when it already finished. */
  cancel(requestId: string): CancelResponse {
    const controller = this.running.get(requestId);
    if (!controller) return { cancelled: false };
    controller.abort();
    return { cancelled: true };
  }
}
