// SPDX-License-Identifier: GPL-3.0-or-later

import { join } from 'node:path';
import { utilityProcess } from 'electron';
import type { ShellChild } from './shell-process';

/**
 * Starts a shell host as an Electron utility process. It gets an empty
 * environment, because main's may hold secrets (a `MONGODB_URI`, AWS keys),
 * and no output streams. It never receives credentials; in later slices its
 * database calls come back to main.
 */
export function forkShellHost(): ShellChild {
  const child = utilityProcess.fork(join(__dirname, 'shell-host.js'), [], {
    serviceName: 'Burrowly Shell',
    env: {},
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
