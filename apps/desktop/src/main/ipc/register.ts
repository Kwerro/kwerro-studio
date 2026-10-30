// SPDX-License-Identifier: GPL-3.0-or-later

import { ipcMain } from 'electron';
import { ipcChannels, type IpcChannel } from '@burrowly/shared';
import { createIpcHandler, type CreateHandlerOptions, type IpcHandler } from './create-handler';

/** Registers one validated `ipcMain.handle` listener per contract channel. */
export function registerIpcHandlers(
  handlers: { [C in IpcChannel]: IpcHandler<C> },
  options: CreateHandlerOptions,
): void {
  for (const channel of ipcChannels) {
    const handle = createIpcHandler(
      channel,
      handlers[channel] as IpcHandler<typeof channel>,
      options,
    );
    ipcMain.handle(channel, (event, rawRequest: unknown) =>
      handle({ senderUrl: event.senderFrame?.url }, rawRequest),
    );
  }
}
