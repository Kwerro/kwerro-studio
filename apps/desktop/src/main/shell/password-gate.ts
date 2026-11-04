// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * While the server hashes the password of a `createUser` or `updateUser`, it
 * shows the command, password included, to anyone who lists current
 * operations, and users may always list their own. So shell code could read
 * back the password `passwordPrompt()` keeps from it, by polling `$currentOp`
 * while the command runs. Filtering replies would not hold: a pipeline can
 * change the value on the server first.
 *
 * Instead the two never overlap. A command with a password waits for reads of
 * current operations to end, and new ones wait for it, across the whole app:
 * Script mode and pipelines that write can list operations too, so
 * `ReadOperations` holds the one gate. Reads wait rather than fail: these
 * commands take milliseconds. Taking the gate twice for one read can deadlock
 * behind a waiting command, so each path takes it in one place.
 */

const OPERATIONS_WORDS = new Set(['currentOp', '$currentOp']);

/** Whether a stage list or command, as the driver takes it, can list current operations. */
export function namesCurrentOps(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(namesCurrentOps);
  if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) return false;
  const fields = value instanceof Map ? [...value.entries()] : Object.entries(value);
  return fields.some(([key, field]) => OPERATIONS_WORDS.has(String(key)) || namesCurrentOps(field));
}

export class PasswordGate {
  private readonly reads = new Set<Promise<unknown>>();
  /** The last password command; new reads and commands queue behind it. */
  private sending: Promise<unknown> | undefined;

  /** Runs a command holding a password, with no read of current operations under way. */
  sendingPassword<T>(send: () => Promise<T>): Promise<T> {
    const before = this.sending;
    const run = (async () => {
      await before?.catch(() => undefined);
      await Promise.allSettled(this.reads);
      return send();
    })();
    const done = run
      .catch(() => undefined)
      .finally(() => {
        if (this.sending === done) this.sending = undefined;
      });
    this.sending = done;
    return run;
  }

  /** Runs a read that can see current operations, with no password command under way. */
  async readingOperations<T>(read: () => Promise<T>): Promise<T> {
    while (this.sending) await this.sending;
    const running = read();
    const tracked = running.catch(() => undefined).finally(() => this.reads.delete(tracked));
    this.reads.add(tracked);
    return running;
  }

  /** Runs a read, through the gate when it can see current operations. */
  readingWhen<T>(seesOperations: boolean, read: () => Promise<T>): Promise<T> {
    return seesOperations ? this.readingOperations(read) : read();
  }
}
