// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { namesCurrentOps, PasswordGate } from './password-gate';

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

describe('namesCurrentOps', () => {
  it('finds the word as a key, at any depth, in maps too', () => {
    expect(namesCurrentOps({ currentOp: 1 })).toBe(true);
    expect(namesCurrentOps([{ $currentOp: {} }])).toBe(true);
    expect(namesCurrentOps({ explain: { pipeline: [{ $currentOp: {} }] } })).toBe(true);
    expect(namesCurrentOps([new Map([['$currentOp', {}]])])).toBe(true);
  });

  it('leaves everything else alone', () => {
    expect(namesCurrentOps([{ $match: { a: 'currentOp' } }])).toBe(false);
    expect(namesCurrentOps({ ping: 1, data: new Uint8Array(4) })).toBe(false);
    expect(namesCurrentOps(null)).toBe(false);
  });
});

describe('readingWhen', () => {
  it('waits for a password command only when it sees operations', async () => {
    const gate = new PasswordGate();
    let finish = () => {};
    const sending = gate.sendingPassword(() => new Promise<void>((done) => (finish = done)));
    await Promise.resolve();
    await expect(gate.readingWhen(false, () => Promise.resolve('at once'))).resolves.toBe(
      'at once',
    );
    let read = false;
    const held = gate.readingWhen(true, () => {
      read = true;
      return Promise.resolve();
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(read).toBe(false);
    finish();
    await Promise.all([sending, held]);
    expect(read).toBe(true);
  });
});
