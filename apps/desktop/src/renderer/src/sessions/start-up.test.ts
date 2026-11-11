// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type SessionListResponse, type SessionStartup } from '@burrowly/shared';
import { nameProblem } from './session-names';
import { startUpChoice } from './start-up';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const summary = (id: string, name: string) => ({
  id,
  name,
  updatedAt: '2026-11-11T00:00:00.000Z',
  openedAt: '2026-11-11T00:00:00.000Z',
  tabCount: 1,
  connections: [],
});
const list = (lastOpenedId: string | null = A): SessionListResponse => ({
  sessions: [summary(A, 'Reports'), summary(B, 'Unnamed-1')],
  lastOpenedId,
  unreadable: 0,
});
const settings = (startup: SessionStartup, keep = true) => ({
  sessions: { ...DEFAULT_SETTINGS.sessions, startup, keep },
});

describe('startUpChoice', () => {
  it('shows the picker by default once sessions exist', () => {
    expect(startUpChoice(settings('picker'), list(), false)).toEqual({ kind: 'picker' });
  });

  it('starts a new session on the first run, with sessions off, or when asked to', () => {
    const none: SessionListResponse = { sessions: [], lastOpenedId: null, unreadable: 1 };
    expect(startUpChoice(settings('picker'), none, false)).toEqual({ kind: 'new' });
    expect(startUpChoice(settings('picker', false), list(), false)).toEqual({ kind: 'new' });
    expect(startUpChoice(settings('new'), list(), false)).toEqual({ kind: 'new' });
  });

  it('reopens the last session only offering to connect, or shows the picker without one', () => {
    expect(startUpChoice(settings('last'), list(), false)).toEqual({ kind: 'last', id: A });
    expect(startUpChoice(settings('last'), list(null), false)).toEqual({ kind: 'picker' });
  });

  it('starts a new session, without asking, when the window reloads', () => {
    expect(startUpChoice(settings('picker'), list(), true)).toEqual({ kind: 'new' });
    expect(startUpChoice(settings('last'), list(), true)).toEqual({ kind: 'new' });
  });
});

describe('nameProblem', () => {
  const sessions = list().sessions;
  it('accepts a new name, and the session’s own name in another case', () => {
    expect(nameProblem('Weekly', A, sessions)).toBeNull();
    expect(nameProblem(' reports ', A, sessions)).toBeNull();
  });

  it('refuses an empty, too long, unprintable or taken name', () => {
    expect(nameProblem('  ', A, sessions)).toBe('sessions.rename.empty');
    expect(nameProblem('x'.repeat(101), A, sessions)).toBe('sessions.rename.tooLong');
    expect(nameProblem('a\tb', A, sessions)).toBe('sessions.rename.invalid');
    expect(nameProblem('UNNAMED-1', A, sessions)).toBe('sessions.rename.taken');
  });
});
