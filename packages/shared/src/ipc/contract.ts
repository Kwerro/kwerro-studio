// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/**
 * The typed IPC contract: the single source of truth for every message that
 * crosses the renderer/main boundary. Each channel declares a Zod schema for
 * its request payload and its response payload. The main process validates
 * every request against `request` before running a handler, and validates
 * the handler's result against `response` before replying.
 */

export const AppInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  platform: z.enum(['darwin', 'win32', 'linux', 'other']),
  arch: z.string(),
  versions: z.object({
    electron: z.string(),
    chrome: z.string(),
    node: z.string(),
  }),
});
export type AppInfo = z.infer<typeof AppInfoSchema>;

export const PING_MESSAGE_MAX_LENGTH = 1_000;

export const PingRequestSchema = z.strictObject({
  message: z.string().min(1).max(PING_MESSAGE_MAX_LENGTH),
});
export type PingRequest = z.infer<typeof PingRequestSchema>;

export const PingResponseSchema = z.object({
  message: z.string(),
  receivedAt: z.string().datetime(),
});
export type PingResponse = z.infer<typeof PingResponseSchema>;

export const ipcContract = {
  'app:get-info': {
    request: z.undefined(),
    response: AppInfoSchema,
  },
  'system:ping': {
    request: PingRequestSchema,
    response: PingResponseSchema,
  },
} as const satisfies Record<string, { request: z.ZodType; response: z.ZodType }>;

export type IpcContract = typeof ipcContract;
export type IpcChannel = keyof IpcContract;
export type IpcRequest<C extends IpcChannel> = z.input<IpcContract[C]['request']>;
export type IpcResponse<C extends IpcChannel> = z.output<IpcContract[C]['response']>;

export const ipcChannels = Object.keys(ipcContract) as IpcChannel[];

export function isIpcChannel(value: unknown): value is IpcChannel {
  return typeof value === 'string' && Object.hasOwn(ipcContract, value);
}
