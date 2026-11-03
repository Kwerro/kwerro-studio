// SPDX-License-Identifier: GPL-3.0-or-later

import { join } from 'node:path';
import { runShellHost } from './host';

/*
 * The entry of a shell host, an Electron utility process that main starts for
 * each shell tab. It talks only to main, through its parent port.
 */

const parentPort = process.parentPort;

runShellHost({
  port: {
    postMessage: (message) => parentPort.postMessage(message),
    onMessage: (listener) => parentPort.on('message', (event) => listener(event.data)),
  },
  workerPath: join(__dirname, 'shell-worker.js'),
  wasmPath: join(__dirname, 'quickjs.wasm'),
  onFatal: () => process.exit(1),
});
