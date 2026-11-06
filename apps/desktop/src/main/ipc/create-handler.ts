// SPDX-License-Identifier: GPL-3.0-or-later

import {
  ipcContract,
  ipcFail,
  ipcOk,
  type IpcChannel,
  type IpcParsedRequest,
  type IpcResponse,
  type IpcResult,
} from '@burrowly/shared';
import type { Logger } from '../logger';
import { UserFacingError } from './user-facing-error';

export type IpcHandler<C extends IpcChannel> = (
  request: IpcParsedRequest<C>,
) => IpcResponse<C> | Promise<IpcResponse<C>>;

export interface IpcCallContext {
  /** URL of the frame that sent the message, if known. */
  senderUrl: string | undefined;
}

export interface CreateHandlerOptions {
  logger: Logger;
  isTrustedSender: (senderUrl: string | undefined, channel: IpcChannel) => boolean;
}

/** An error's code, such as `ENOENT` or a server's number, when it has one that says nothing more. */
function errorCode(error: unknown): string | number | undefined {
  const code: unknown = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'number' && Number.isInteger(code)) return code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(code) ? code : undefined;
}

/**
 * Wraps a typed handler with the checks every IPC call must pass:
 * the sender must be our own renderer, the request must match the
 * contract's schema, and the handler's reply must match the response schema.
 * Never throws: failures become an `{ ok: false }` result.
 */
export function createIpcHandler<C extends IpcChannel>(
  channel: C,
  handler: IpcHandler<C>,
  { logger, isTrustedSender }: CreateHandlerOptions,
): (context: IpcCallContext, rawRequest: unknown) => Promise<IpcResult<IpcResponse<C>>> {
  const { request: requestSchema, response: responseSchema } = ipcContract[channel];

  return async (context, rawRequest) => {
    if (!isTrustedSender(context.senderUrl, channel)) {
      logger.warn('ipc.rejected_sender', { channel });
      return ipcFail('FORBIDDEN', 'This request is not allowed.');
    }

    const parsedRequest = requestSchema.safeParse(rawRequest);
    if (!parsedRequest.success) {
      // Log only the shape of the failure (paths and codes), never the payload.
      logger.warn('ipc.invalid_request', {
        channel,
        issues: parsedRequest.error.issues.map((i) => ({ path: i.path, code: i.code })),
      });
      return ipcFail('INVALID_REQUEST', 'The request was not valid.');
    }

    let rawResponse: unknown;
    try {
      rawResponse = await handler(parsedRequest.data as IpcParsedRequest<C>);
    } catch (error: unknown) {
      if (error instanceof UserFacingError) {
        logger.warn('ipc.handler_refused', { channel, code: error.code });
        return ipcFail(error.code, error.message);
      }
      // A message may quote a path, a document or the server's words: only its kind is logged.
      const code = errorCode(error);
      logger.error('ipc.handler_failed', {
        channel,
        error: error instanceof Error ? error.name : typeof error,
        ...(code !== undefined && { code }),
      });
      return ipcFail('INTERNAL', 'Something went wrong. See the logs for details.');
    }

    const parsedResponse = responseSchema.safeParse(rawResponse);
    if (!parsedResponse.success) {
      logger.error('ipc.invalid_response', { channel });
      return ipcFail('INVALID_RESPONSE', 'Something went wrong. See the logs for details.');
    }
    return ipcOk(parsedResponse.data as IpcResponse<C>);
  };
}
