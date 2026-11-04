// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OutputBatcher } from './output-batcher';

describe('OutputBatcher', () => {
  let sent: Array<[string[], number]>;

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
  });
  afterEach(() => vi.useRealTimers());

  const make = (options: { maxLines?: number; maxBytes?: number } = {}) =>
    new OutputBatcher({ send: (lines, dropped) => sent.push([lines, dropped]), ...options });

  it('sends what arrived at most every 250 ms', async () => {
    const batcher = make();
    batcher.add(['a'], 0);
    await vi.advanceTimersByTimeAsync(100);
    batcher.add(['b', 'c'], 0);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(150);
    expect(sent).toEqual([[['a', 'b', 'c'], 0]]);
    batcher.add(['d'], 0);
    await vi.advanceTimersByTimeAsync(249);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([
      [['a', 'b', 'c'], 0],
      [['d'], 0],
    ]);
  });

  it('sends at once on flush, and nothing when nothing waits', () => {
    const batcher = make();
    batcher.flush();
    batcher.add(['a'], 2);
    batcher.flush();
    batcher.flush();
    expect(sent).toEqual([[['a'], 2]]);
  });

  it('drops the oldest lines past the limits, counting them with the host’s', () => {
    const lines = make({ maxLines: 2 });
    lines.add(['1', '2'], 3);
    lines.add(['3'], 0);
    lines.flush();
    const bytes = make({ maxBytes: 4 });
    bytes.add(['aa', 'bb', 'cc'], 0);
    bytes.flush();
    expect(sent).toEqual([
      [['2', '3'], 4],
      [['bb', 'cc'], 1],
    ]);
  });
});
