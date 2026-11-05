// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { BatchPacker } from './batch-packer';
import { CreditGate } from './credit-gate';

const document = (size: number, fill = 1) => new Uint8Array(size).fill(fill);

describe('BatchPacker', () => {
  it('closes a batch at the document limit', () => {
    const packer = new BatchPacker(2, 100);
    expect(packer.add(document(5))).toEqual([]);
    const [batch] = packer.add(document(5, 2));
    expect(batch?.documents).toBe(2);
    expect([...(batch?.bytes ?? [])]).toEqual([1, 1, 1, 1, 1, 2, 2, 2, 2, 2]);
    expect(packer.flush()).toBeUndefined();
  });

  it('closes a batch at the size limit', () => {
    const packer = new BatchPacker(100, 10);
    packer.add(document(4));
    expect(packer.add(document(6)).map(({ documents }) => documents)).toEqual([2]);
  });

  it('starts a new batch rather than pass the size limit', () => {
    const packer = new BatchPacker(100, 10);
    packer.add(document(8));
    const closed = packer.add(document(4));
    expect(closed.map(({ bytes }) => bytes.length)).toEqual([8]);
    expect(packer.flush()?.bytes.length).toBe(4);
  });

  it('lets one large document pass the size limit, alone', () => {
    const packer = new BatchPacker(100, 10);
    packer.add(document(4));
    const closed = packer.add(document(50));
    expect(closed.map(({ documents, bytes }) => [documents, bytes.length])).toEqual([
      [1, 4],
      [1, 50],
    ]);
  });

  it('flushes what is left, once', () => {
    const packer = new BatchPacker(100, 100);
    packer.add(document(3));
    expect(packer.flush()?.documents).toBe(1);
    expect(packer.flush()).toBeUndefined();
  });

  it('copies, because a document may share a chunk that is used again', () => {
    const packer = new BatchPacker(100, 100);
    const chunk = document(3);
    packer.add(chunk);
    chunk.fill(9);
    expect([...(packer.flush()?.bytes ?? [])]).toEqual([1, 1, 1]);
  });
});

describe('CreditGate', () => {
  it('gives what it has at once', async () => {
    const gate = new CreditGate(2);
    await gate.take();
    await gate.take();
  });

  it('waits for a credit, in order', async () => {
    const gate = new CreditGate();
    const order: number[] = [];
    const first = gate.take().then(() => order.push(1));
    const second = gate.take().then(() => order.push(2));
    await Promise.resolve();
    expect(order).toEqual([]);
    gate.grant(1);
    await first;
    expect(order).toEqual([1]);
    gate.grant(1);
    await second;
    expect(order).toEqual([1, 2]);
  });

  it('keeps credits nobody is waiting for', async () => {
    const gate = new CreditGate();
    gate.grant(2);
    await gate.take();
    await gate.take();
  });

  it('rejects whoever waits, and whoever comes later, once closed', async () => {
    const gate = new CreditGate();
    const waiting = gate.take();
    gate.close(new Error('stopped'));
    await expect(waiting).rejects.toThrow('stopped');
    gate.grant(1);
    await expect(gate.take()).rejects.toThrow('stopped');
  });

  it('keeps the first reason', async () => {
    const gate = new CreditGate();
    gate.close(new Error('first'));
    gate.close(new Error('second'));
    await expect(gate.take()).rejects.toThrow('first');
  });
});
