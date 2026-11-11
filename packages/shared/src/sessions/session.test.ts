// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { SettingsPatchSchema } from '../app/settings';
import { SessionSaveRequestSchema } from './ipc';
import {
  SESSION_TABS_MAX,
  SessionNameSchema,
  SessionSnapshotSchema,
  nextUnnamedName,
  sameSessionName,
  sessionConnections,
  type SessionTab,
} from './session';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const collectionTab = (overrides: Partial<SessionTab> = {}): SessionTab =>
  ({
    kind: 'collection',
    connectionId: A,
    database: 'shop',
    collection: 'orders',
    type: 'collection',
    editorMode: 'fields',
    draft: { filter: '{ status: "A" }', projection: '', sort: '', skip: 0, limit: 0 },
    script: '',
    optionsOpen: false,
    section: 'documents',
    view: 'tree',
    jsonMode: 'relaxed',
    pageSize: 50,
    pipeline: { mode: 'builder', stages: [], raw: '', sampleInput: true },
    ...overrides,
  }) as SessionTab;

describe('session snapshots', () => {
  it('accepts each kind of tab', () => {
    const snapshot = {
      tabs: [
        collectionTab(),
        { kind: 'shell', connectionId: A, database: 'test', draft: 'db.stats()' },
        { kind: 'server', connectionId: B, section: 'users', database: null },
      ],
      activeTab: 2,
    };
    expect(SessionSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it('refuses anything a tab does not keep, such as results or a URI', () => {
    expect(
      SessionSnapshotSchema.safeParse({ tabs: [{ ...collectionTab(), results: [] }], activeTab: 0 })
        .success,
    ).toBe(false);
    expect(
      SessionSnapshotSchema.safeParse({
        tabs: [{ ...collectionTab(), connectionId: 'mongodb://user:pw@host' }],
        activeTab: 0,
      }).success,
    ).toBe(false);
  });

  it('refuses an active tab that is not one of the tabs, and too many tabs', () => {
    expect(SessionSnapshotSchema.safeParse({ tabs: [collectionTab()], activeTab: 1 }).success).toBe(
      false,
    );
    const tabs = Array.from({ length: SESSION_TABS_MAX + 1 }, () => collectionTab());
    expect(SessionSnapshotSchema.safeParse({ tabs, activeTab: null }).success).toBe(false);
  });

  it('refuses a page size the tab cannot show', () => {
    expect(
      SessionSaveRequestSchema.safeParse({
        id: A,
        snapshot: { tabs: [collectionTab({ pageSize: 7 } as Partial<SessionTab>)], activeTab: 0 },
      }).success,
    ).toBe(false);
  });

  it('lists the connections a session uses, in tab order, with their tab counts', () => {
    expect(
      sessionConnections({
        tabs: [
          collectionTab({ connectionId: B }),
          collectionTab(),
          { kind: 'server', connectionId: B, section: 'status', database: null },
        ],
        activeTab: null,
      }),
    ).toEqual([
      { connectionId: B, tabs: 2 },
      { connectionId: A, tabs: 1 },
    ]);
  });
});

describe('session names', () => {
  it('are trimmed, 1 to 100 characters, without control characters', () => {
    expect(SessionNameSchema.parse('  Reports  ')).toBe('Reports');
    expect(SessionNameSchema.safeParse('   ').success).toBe(false);
    expect(SessionNameSchema.safeParse('x'.repeat(101)).success).toBe(false);
    expect(SessionNameSchema.safeParse('a\nb').success).toBe(false);
    expect(SessionNameSchema.parse('Café ✓ 2026')).toBe('Café ✓ 2026');
  });

  it('give new sessions the lowest Unnamed number free', () => {
    expect(nextUnnamedName([])).toBe('Unnamed-1');
    expect(nextUnnamedName(['Unnamed-1', 'unnamed-2', 'Unnamed-4'])).toBe('Unnamed-3');
    expect(nextUnnamedName(['Unnamed-01', 'Unnamed-1x', 'Reports'])).toBe('Unnamed-1');
  });

  it('clash ignoring case and outer spaces', () => {
    expect(sameSessionName('Reports', ' reports ')).toBe(true);
    expect(sameSessionName('Reports', 'Reports 2')).toBe(false);
  });
});

describe('session settings', () => {
  it('change one part at a time, and a change must name something', () => {
    expect(SettingsPatchSchema.safeParse({ sessions: { startup: 'new' } }).success).toBe(true);
    expect(SettingsPatchSchema.safeParse({ sessions: {} }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ sessions: { startup: 'restore' } }).success).toBe(false);
  });
});
