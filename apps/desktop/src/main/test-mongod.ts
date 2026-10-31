// SPDX-License-Identifier: GPL-3.0-or-later

import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';

/*
 * Integration test files run in parallel processes. Each mongod picks a
 * free port by probing, so two of them can choose the same port and the
 * second fails with "already in use". Starting again picks a new port.
 */

const ATTEMPTS = 5;

async function withRetry<T>(start: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await start();
    } catch (error: unknown) {
      const portTaken = error instanceof Error && /already in use/i.test(error.message);
      if (!portTaken || attempt >= ATTEMPTS) throw error;
    }
  }
}

/** Starts a mongod for a test, retrying when another test process took its port first. */
export function startMongod(
  options?: Parameters<typeof MongoMemoryServer.create>[0],
): Promise<MongoMemoryServer> {
  return withRetry(() => MongoMemoryServer.create(options));
}

/** Starts a replica set for a test, retrying like `startMongod`. */
export function startReplSet(
  options?: Parameters<typeof MongoMemoryReplSet.create>[0],
): Promise<MongoMemoryReplSet> {
  return withRetry(() => MongoMemoryReplSet.create(options));
}
