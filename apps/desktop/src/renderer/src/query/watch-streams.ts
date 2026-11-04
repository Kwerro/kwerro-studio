// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import { parseCanonical, type BsonValue } from '@burrowly/core';
import {
  WATCH_MAX_CHARACTERS,
  WATCH_MAX_EVENTS,
  type WatchEnding,
  type WatchEvents,
} from '@burrowly/shared';
import {
  isCollectionTab,
  useBrowseUi,
  type CollectionTab,
  type OpenTab,
  type ResultView,
} from '../browse/store';
import { errorMessage } from '../error-message';

/*
 * The change streams of `watch(…)` results. Which streams are open follows
 * the tabs: each `watch` result of a tab's latest run has one, and a
 * stream whose result is gone (closed, run again, reset, or its tab
 * closed) is stopped. Events arrive from main in batches; each list keeps
 * the newest WATCH_MAX_EVENTS events and WATCH_MAX_CHARACTERS of them,
 * counting what it drops.
 */

export interface WatchedEvent {
  value: BsonValue;
  /** Too large to send whole: only what changed and where. */
  shortened: boolean;
  characters: number;
}

export interface WatchStream {
  status: 'opening' | 'live' | 'ended' | 'failed';
  streamId: string | null;
  /** Oldest first. */
  events: WatchedEvent[];
  characters: number;
  /** Events dropped by main or here to stay within the caps. */
  dropped: number;
  ended?: { reason: WatchEnding; message?: string };
  /** Why the stream did not open. */
  error?: string;
  /** What to open it again with. */
  source: { connectionId: string; database: string; collection: string; statement: string };
}

interface WatchStreamsState {
  streams: Record<string, WatchStream>;
}

export const useWatchStreams = create<WatchStreamsState>()(() => ({ streams: {} }));

/** A `watch` result's stream: one per tab, run and result. */
export const streamKey = (tab: CollectionTab, view: ResultView, index: number): string =>
  JSON.stringify([tab.id, tab.runId, index, view.text]);

function freshStream(source: WatchStream['source']): WatchStream {
  return { status: 'opening', streamId: null, events: [], characters: 0, dropped: 0, source };
}

/** Which stream key a stream id belongs to, once main has opened it. */
const keysById = new Map<string, string>();
/** Batches that arrived before their stream's id was known here. */
const early = new Map<string, WatchEvents[]>();

function update(key: string, change: (stream: WatchStream) => Partial<WatchStream>): void {
  useWatchStreams.setState((state) => {
    const stream = state.streams[key];
    return stream
      ? { streams: { ...state.streams, [key]: { ...stream, ...change(stream) } } }
      : state;
  });
}

/** Adds a batch to its stream, keeping within the caps. */
export function applyBatch(stream: WatchStream, batch: WatchEvents): Partial<WatchStream> {
  const events = [...stream.events];
  let characters = stream.characters;
  let dropped = stream.dropped + batch.dropped;
  for (const { event, shortened } of batch.events) {
    events.push({ value: parseCanonical(event), shortened, characters: event.length });
    characters += event.length;
  }
  while (events.length > WATCH_MAX_EVENTS || characters > WATCH_MAX_CHARACTERS) {
    const oldest = events.shift();
    if (!oldest) break;
    characters -= oldest.characters;
    dropped += 1;
  }
  return {
    events,
    characters,
    dropped,
    ...(batch.ended && { status: 'ended' as const, ended: batch.ended }),
  };
}

function receive(batch: WatchEvents): void {
  const key = keysById.get(batch.streamId);
  if (!key) {
    early.set(batch.streamId, [...(early.get(batch.streamId) ?? []), batch]);
    return;
  }
  update(key, (stream) => applyBatch(stream, batch));
  if (batch.ended) keysById.delete(batch.streamId);
}

async function open(key: string): Promise<void> {
  const stream = useWatchStreams.getState().streams[key];
  if (!stream) return;
  try {
    const { streamId } = await window.burrowly.script.watchStart({
      ...stream.source,
      recordHistory: true,
    });
    if (!useWatchStreams.getState().streams[key]) {
      // Its result went away while it opened.
      void window.burrowly.script.watchStop({ streamId }).catch(() => undefined);
      return;
    }
    keysById.set(streamId, key);
    update(key, () => ({ streamId, status: 'live' }));
    for (const batch of early.get(streamId) ?? []) receive(batch);
    early.delete(streamId);
  } catch (error: unknown) {
    update(key, () => ({ status: 'failed', error: errorMessage(error) }));
  }
}

function stopStream(stream: WatchStream): void {
  if (stream.streamId && stream.status === 'live') {
    void window.burrowly.script.watchStop({ streamId: stream.streamId }).catch(() => undefined);
  }
}

/** Opens the streams the tabs' results want, and stops the ones no longer wanted. */
function sync(tabs: OpenTab[]): void {
  const wanted = new Map<string, WatchStream['source']>();
  for (const tab of tabs.filter(isCollectionTab)) {
    tab.results.forEach((view, index) => {
      if (view.run !== 'watch') return;
      wanted.set(streamKey(tab, view, index), {
        connectionId: tab.connectionId,
        database: tab.database,
        collection: tab.collection,
        statement: view.text,
      });
    });
  }
  const { streams } = useWatchStreams.getState();
  const next: Record<string, WatchStream> = {};
  const opening: string[] = [];
  for (const [key, stream] of Object.entries(streams)) {
    if (wanted.has(key)) next[key] = stream;
    else stopStream(stream);
  }
  for (const [key, source] of wanted) {
    if (next[key]) continue;
    next[key] = freshStream(source);
    opening.push(key);
  }
  if (opening.length > 0 || Object.keys(next).length !== Object.keys(streams).length) {
    useWatchStreams.setState({ streams: next });
  }
  for (const key of opening) void open(key);
}

let started = false;

/** Starts following the tabs and main's events; once, when the first collection tab shows. */
export function startWatchStreams(): void {
  if (started) return;
  started = true;
  window.burrowly.script.onWatchEvents(receive);
  sync(useBrowseUi.getState().tabs);
  useBrowseUi.subscribe((ui, previous) => {
    if (ui.tabs !== previous.tabs) sync(ui.tabs);
  });
}

/** Stops a live stream; its events stay on screen. */
export function stopWatch(key: string): void {
  const stream = useWatchStreams.getState().streams[key];
  if (stream) stopStream(stream);
}

/** Opens a stream again from scratch, after it stopped or failed. */
export function restartWatch(key: string): void {
  const stream = useWatchStreams.getState().streams[key];
  if (!stream) return;
  stopStream(stream);
  if (stream.streamId) keysById.delete(stream.streamId);
  useWatchStreams.setState((state) => ({
    streams: { ...state.streams, [key]: freshStream(stream.source) },
  }));
  void open(key);
}

/** Empties the list, keeping the stream as it is. */
export function clearWatch(key: string): void {
  update(key, () => ({ events: [], characters: 0, dropped: 0 }));
}
