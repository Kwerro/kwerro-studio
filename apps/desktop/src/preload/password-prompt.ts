// SPDX-License-Identifier: GPL-3.0-or-later

import { contextBridge, ipcRenderer } from 'electron';
import type { IpcChannel } from '@burrowly/shared';

/*
 * The preload of the password prompt, a window of its own so that a password
 * is never in the main renderer. It offers one function; Cancel just closes
 * the window, which main takes as the answer.
 */

const ANSWER: IpcChannel = 'shell-password:answer';

contextBridge.exposeInMainWorld('burrowlyPrompt', {
  submit: (password: string): Promise<unknown> => ipcRenderer.invoke(ANSWER, { password }),
});
