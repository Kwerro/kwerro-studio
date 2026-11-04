// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { PasswordGate } from './password-gate';

function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe('PasswordGate', () => {
  it('holds a read while a password command runs', async () => {
    const gate = new PasswordGate();
    const log: string[] = [];
    const command = deferred();
    const sending = gate.sendingPassword(() => {
      log.push('command starts');
      return command.promise;
    });
    const reading = gate.readingOperations(async () => {
      log.push('read starts');
      return Promise.resolve();
    });
    await settled();
    expect(log).toEqual(['command starts']);
    command.resolve();
    await Promise.all([sending, reading]);
    expect(log).toEqual(['command starts', 'read starts']);
  });

  it('holds a password command until reads under way end', async () => {
    const gate = new PasswordGate();
    const log: string[] = [];
    const read = deferred();
    const reading = gate.readingOperations(() => read.promise);
    await settled();
    const sending = gate.sendingPassword(async () => {
      log.push('command starts');
      return Promise.resolve();
    });
    await settled();
    expect(log).toEqual([]);
    read.resolve();
    await Promise.all([sending, reading]);
    expect(log).toEqual(['command starts']);
  });

  it('cannot be starved: a read that comes later waits behind the command', async () => {
    const gate = new PasswordGate();
    const log: string[] = [];
    const first = deferred();
    const reading = gate.readingOperations(() => first.promise);
    await settled();
    const sending = gate.sendingPassword(async () => {
      log.push('command');
      return Promise.resolve();
    });
    const later = gate.readingOperations(async () => {
      log.push('later read');
      return Promise.resolve();
    });
    await settled();
    first.resolve();
    await Promise.all([reading, sending, later]);
    expect(log).toEqual(['command', 'later read']);
  });

  it('runs password commands one at a time', async () => {
    const gate = new PasswordGate();
    const log: string[] = [];
    const first = deferred();
    const one = gate.sendingPassword(() => {
      log.push('one');
      return first.promise;
    });
    const two = gate.sendingPassword(async () => {
      log.push('two');
      return Promise.resolve();
    });
    await settled();
    expect(log).toEqual(['one']);
    first.resolve();
    await Promise.all([one, two]);
    expect(log).toEqual(['one', 'two']);
  });

  it('lets reads run together, and goes on after a failure', async () => {
    const gate = new PasswordGate();
    const log: string[] = [];
    const failing = deferred();
    const sending = gate.sendingPassword(() => failing.promise);
    failing.reject(new Error('refused'));
    await expect(sending).rejects.toThrow('refused');
    const held = deferred();
    const one = gate.readingOperations(() => held.promise);
    const two = gate.readingOperations(async () => {
      log.push('two');
      return Promise.resolve();
    });
    await two;
    expect(log).toEqual(['two']);
    held.resolve();
    await one;
    const failedRead = gate.readingOperations(() => Promise.reject(new Error('no')));
    await expect(failedRead).rejects.toThrow('no');
    await expect(gate.sendingPassword(() => Promise.resolve('sent'))).resolves.toBe('sent');
  });
});
