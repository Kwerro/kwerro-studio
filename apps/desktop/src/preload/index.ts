// SPDX-License-Identifier: GPL-3.0-or-later

import { contextBridge, ipcRenderer } from 'electron';
import type { IpcChannel, IpcRequest, IpcResponse } from '@burrowly/shared';
// Zod-free subpaths keep the sandboxed preload bundle small; validation happens in main.
import { BURROWLY_API_KEY, type BurrowlyApi } from '@burrowly/shared/ipc/api';
import { IpcCallError, type IpcResult } from '@burrowly/shared/ipc/result';

/**
 * Calls a contract channel and unwraps the result envelope. Kept private to
 * this module: `ipcRenderer` itself is never exposed to the renderer.
 */
async function invoke<C extends IpcChannel>(
  channel: C,
  request: IpcRequest<C>,
): Promise<IpcResponse<C>> {
  const result = (await ipcRenderer.invoke(channel, request)) as IpcResult<IpcResponse<C>>;
  if (!result.ok) throw new IpcCallError(result.error);
  return result.data;
}

const api: BurrowlyApi = {
  app: {
    getInfo: () => invoke('app:get-info', undefined),
  },
  system: {
    ping: (request) => invoke('system:ping', request),
  },
  connections: {
    list: () => invoke('connections:list', undefined),
    save: (request) => invoke('connections:save', request),
    delete: (request) => invoke('connections:delete', request),
  },
};

contextBridge.exposeInMainWorld(BURROWLY_API_KEY, api);
