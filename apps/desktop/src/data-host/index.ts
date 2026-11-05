// SPDX-License-Identifier: GPL-3.0-or-later

import { runDataHost } from './host';
import { dataTasks } from './tasks';

/*
 * The entry of a data host, an Electron utility process that main starts for
 * each job. It talks only to main, through its parent port.
 */

const parentPort = process.parentPort;

runDataHost({
  port: {
    postMessage: (message) => parentPort.postMessage(message),
    onMessage: (listener) => parentPort.on('message', (event) => listener(event.data)),
  },
  tasks: dataTasks,
  onFatal: () => process.exit(1),
});
