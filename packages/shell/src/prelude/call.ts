// SPDX-License-Identifier: GPL-3.0-or-later

import { NotData, TooLarge, fromCanonical, toCanonical } from './ejson';
import { VALUE_MAX_LENGTH } from './limits';

/*
 * Database calls: the prelude's one way to reach a server, through main.
 *
 * While the engine runs the input itself, a call suspends QuickJS until main
 * answers, so database methods return their values directly and need no
 * `await`. Code that runs later, from the job queue (after an `await`, in a
 * `.then`), cannot suspend: there a call returns a promise instead. Methods
 * are written once, as generators that `yield` each call, and `drive` runs
 * them either way.
 */

/** What the engine adds to the bridge for calls. */
export interface CallHost {
  /** Suspends until main answers; only while `canSuspend()`. */
  callSync(request: string): string;
  callAsync(request: string): Promise<string>;
  canSuspend(): boolean;
}

let host: CallHost | undefined;

export function setCallHost(bridge: CallHost): void {
  host = bridge;
}

interface Reply {
  ok: boolean;
  ejson?: string;
  error?: { name: string; message: string; code?: number; codeName?: string };
}

function readReply(text: string): unknown {
  const reply = JSON.parse(text) as Reply;
  if (reply.ok) return fromCanonical(reply.ejson ?? 'null');
  const failure = reply.error ?? { name: 'Error', message: 'The call failed.' };
  const error = new Error(failure.message);
  error.name = failure.name;
  if (failure.code !== undefined) {
    Object.assign(error, { code: failure.code, codeName: failure.codeName });
  }
  throw error;
}

/** Sends an operation to main: its reply, or a promise of it after an `await`. */
export function request(operation: Record<string, unknown>): unknown {
  if (!host) throw new Error('This shell has no connection to a database.');
  const text = JSON.stringify(operation);
  // Always through the bridge, never a copy of its functions.
  if (host.canSuspend()) return readReply(host.callSync(text));
  return host.callAsync(text).then(readReply);
}

/** A value as canonical Extended JSON for a call, naming the argument when it cannot be sent. */
export function argument(name: string, value: unknown): string {
  try {
    return toCanonical(value, VALUE_MAX_LENGTH);
  } catch (error: unknown) {
    if (error instanceof NotData) {
      throw new TypeError(`The ${name} holds a value that cannot be sent to the server.`, {
        cause: error,
      });
    }
    if (error instanceof TooLarge) {
      throw new RangeError(`The ${name} is too large to send.`, { cause: error });
    }
    throw error;
  }
}

/** Follows a call's result, now or once its promise settles. */
export function andThen<T>(result: unknown, next: (value: unknown) => T): T | Promise<T> {
  return result instanceof Promise ? result.then(next) : next(result);
}

/** A method's steps: each `yield` hands over a call's result (or a promise of it). */
export type Flow<T> = Generator<unknown, T, unknown>;

/** A flow of one call, for `drive`: its reply, or a promise of it. */
export function* requestFlow(operation: Record<string, unknown>): Flow<unknown> {
  return yield request(operation);
}

/** Runs a flow: synchronously while calls answer at once, as a promise once one does not. */
export function drive<T>(flow: Flow<T>): T | Promise<T> {
  let step = flow.next();
  while (!step.done) {
    if (step.value instanceof Promise) return driveAsync(flow, step.value);
    step = flow.next(step.value);
  }
  return step.value;
}

async function driveAsync<T>(flow: Flow<T>, first: Promise<unknown>): Promise<T> {
  let pending: unknown = first;
  for (;;) {
    let value: unknown;
    let failed = false;
    try {
      value = await pending;
    } catch (error: unknown) {
      failed = true;
      value = error;
    }
    const step = failed ? flow.throw(value) : flow.next(value);
    if (step.done) return step.value;
    pending = step.value;
  }
}
