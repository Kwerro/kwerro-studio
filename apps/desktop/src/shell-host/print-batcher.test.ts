// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { PrintBatcher } from './print-batcher';

function setUp(options: { maxLines?: number; maxBytes?: number } = {}) {
  let now = 0;
  const sent: Array<[string[], number]> = [];
  const batcher = new PrintBatcher({
    send: (lines, dropped) => sent.push([lines, dropped]),
    now: () => now,
    ...options,
  });
  return {
    batcher,
    sent,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('PrintBatcher', () => {
  it('holds lines until flushed, then sends them in order', () => {
    const { batcher, sent } = setUp();
    batcher.add('a');
    batcher.add('b');
    expect(sent).toEqual([]);
    batcher.flush();
    expect(sent).toEqual([[['a', 'b'], 0]]);
    batcher.flush();
    expect(sent).toHaveLength(1);
  });

  it('sends a batch when 100 ms have passed since the last one', () => {
    const { batcher, sent, advance } = setUp();
    batcher.add('a');
    advance(99);
    batcher.add('b');
    expect(sent).toEqual([]);
    advance(1);
    batcher.add('c');
    expect(sent).toEqual([[['a', 'b', 'c'], 0]]);
  });

  it('sends a batch once a megabyte is waiting', () => {
    const { batcher, sent } = setUp();
    batcher.add('x'.repeat(512 * 1024));
    expect(sent).toEqual([]);
    batcher.add('y'.repeat(512 * 1024));
    expect(sent).toHaveLength(1);
  });

  it('drops the oldest lines past the line limit, and counts them', () => {
    const { batcher, sent } = setUp({ maxLines: 3 });
    for (const line of ['1', '2', '3', '4', '5']) batcher.add(line);
    batcher.flush();
    expect(sent).toEqual([[['3', '4', '5'], 2]]);
  });

  it('drops the oldest lines past the byte limit, and counts them', () => {
    const { batcher, sent } = setUp({ maxBytes: 10 });
    for (const line of ['aaaa', 'bbbb', 'cccc']) batcher.add(line);
    batcher.flush();
    expect(sent).toEqual([[['bbbb', 'cccc'], 1]]);
  });

  it('starts counting again after each batch', () => {
    const { batcher, sent } = setUp({ maxLines: 1 });
    batcher.add('1');
    batcher.add('2');
    batcher.flush();
    batcher.add('3');
    batcher.flush();
    expect(sent).toEqual([
      [['2'], 1],
      [['3'], 0],
    ]);
  });
});
