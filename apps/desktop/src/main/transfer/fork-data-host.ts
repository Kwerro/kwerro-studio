// SPDX-License-Identifier: GPL-3.0-or-later

import { join } from 'node:path';
import { utilityProcess } from 'electron';
import type { DataChild } from './data-host-process';

/**
 * Starts a data host as an Electron utility process, with no output streams
 * and none of main's environment, which may hold secrets (a `MONGODB_URI`,
 * AWS keys). The variable matters: Electron reads an empty `env` as "not
 * given", and the child then inherits everything.
 */
export function forkDataHost(): DataChild {
  const child = utilityProcess.fork(join(__dirname, 'data-host.js'), [], {
    serviceName: 'Burrowly Data',
    env: { BURROWLY_DATA_HOST: '1' },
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
