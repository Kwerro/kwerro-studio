// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { WATCH_MAX_EVENTS } from '@burrowly/shared';
import { applyBatch, type WatchStream } from './watch-streams';

const stream = (overrides: Partial<WatchStream> = {}): WatchStream => ({
  status: 'live',
  streamId: '11111111-1111-4111-8111-111111111111',
  events: [],
  characters: 0,
  dropped: 0,
  source: { connectionId: 'c', database: 'd', collection: 'c', statement: 'db.c.watch()' },
  ...overrides,
});

const event = (n: number) => ({
  event: JSON.stringify({ n: { $numberInt: String(n) } }),
  shortened: false,
});

describe('applyBatch', () => {
  it('adds events oldest first, with what main dropped', () => {
    const next = applyBatch(stream(), {
      streamId: '11111111-1111-4111-8111-111111111111',
      events: [event(1), event(2)],
      dropped: 3,
    });
    expect(next.events?.map((item) => item.value)).toEqual([
      { type: 'document', fields: [['n', { type: 'int32', value: '1' }]] },
      { type: 'document', fields: [['n', { type: 'int32', value: '2' }]] },
    ]);
    expect(next.dropped).toBe(3);
    expect(next.status).toBeUndefined();
  });

  it('keeps the newest events past the cap, counting the ones it drops', () => {
    let current = stream();
    for (let start = 0; start < WATCH_MAX_EVENTS + 10; start += 100) {
      current = {
        ...current,
        ...applyBatch(current, {
          streamId: current.streamId ?? '',
          events: Array.from({ length: 100 }, (_, i) => event(start + i)),
          dropped: 0,
        }),
      };
    }
    expect(current.events).toHaveLength(WATCH_MAX_EVENTS);
    expect(current.dropped).toBe(100);
    expect(current.events[0]?.value).toEqual({
      type: 'document',
      fields: [['n', { type: 'int32', value: '100' }]],
    });
  });

  it('ends the stream with the reason main gives', () => {
    expect(
      applyBatch(stream(), {
        streamId: '11111111-1111-4111-8111-111111111111',
        events: [],
        dropped: 0,
        ended: { reason: 'timeLimit' },
      }),
    ).toMatchObject({ status: 'ended', ended: { reason: 'timeLimit' } });
  });
});
