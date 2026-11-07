// SPDX-License-Identifier: GPL-3.0-or-later

import { runDataHost, type DataTask } from '../../data-host/host';
import { dataTasks } from '../../data-host/tasks';
import type { DataChild } from './data-host-process';

/**
 * A real data host with its real tasks, in this process, for tests that run
 * without Electron. Messages are copied as they are between real processes.
 * Tests of what main does with a host that lies give it other tasks.
 */
export function forkTestDataHost(tasks: Readonly<Record<string, DataTask>> = dataTasks): DataChild {
  let toHost: (message: unknown) => void = () => undefined;
  let toMain: (message: unknown) => void = () => undefined;
  let killed = false;
  const deliver = (send: () => void) => {
    setImmediate(() => {
      if (!killed) send();
    });
  };
  const host = {
    postMessage: (message: unknown) => {
      const copy = structuredClone(message);
      deliver(() => {
        toMain(copy);
      });
    },
    onMessage: (listener: (message: unknown) => void) => {
      toHost = listener;
    },
  };
  return {
    postMessage: (message) => {
      const copy = structuredClone(message);
      deliver(() => {
        toHost(copy);
      });
    },
    onMessage: (listener) => {
      toMain = listener;
      runDataHost({
        port: host,
        tasks,
        onFatal: () => {
          throw new Error('The data host was sent what main never sends.');
        },
      });
    },
    onExit: () => undefined,
    kill: () => {
      killed = true;
    },
  };
}
