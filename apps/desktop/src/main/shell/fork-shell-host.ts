// SPDX-License-Identifier: GPL-3.0-or-later

import { join } from 'node:path';
import { utilityProcess } from 'electron';
import type { ShellChild } from './shell-process';

/**
 * Starts a shell host as an Electron utility process, with no output streams
 * and none of main's environment, which may hold secrets (a `MONGODB_URI`,
 * AWS keys). The variable matters: Electron reads an empty `env` as "not
 * given", and the child then inherits everything. The host never receives
 * credentials; its database calls come back to main.
 */
export function forkShellHost(): ShellChild {
  const child = utilityProcess.fork(join(__dirname, 'shell-host.js'), [], {
    serviceName: 'Burrowly Shell',
    env: { BURROWLY_SHELL_HOST: '1' },
    stdio: 'ignore',
  });
  return {
    postMessage: (message) => child.postMessage(message),
    onMessage: (listener) => child.on('message', listener),
    onExit: (listener) => child.on('exit', listener),
    kill: () => {
      child.kill();
    },
  };
}
