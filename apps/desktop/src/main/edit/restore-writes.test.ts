// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonDocument } from '@burrowly/core';
import { describe, expect, it } from 'vitest';
import { assertRestoreStep, type RestoreStep } from './restore-writes';

const NO_OPTIONS: BsonDocument = { type: 'document', fields: [] };
const STAGING = 'burrowly-restore-0123abcd-0';

describe('assertRestoreStep', () => {
  it('refuses every step in a system database', () => {
    for (const database of ['admin', 'config', 'local']) {
      expect(() =>
        assertRestoreStep(database, { kind: 'create', name: 'a', options: NO_OPTIONS }),
      ).toThrow('system databases');
    }
  });

  it('refuses system collections, buckets included', () => {
    const steps: RestoreStep[] = [
      { kind: 'create', name: 'system.users', options: NO_OPTIONS },
      { kind: 'index', name: 'system.js', index: NO_OPTIONS },
      { kind: 'drop', name: 'system.buckets.s' },
      { kind: 'rename', from: STAGING, to: 'system.views', dropTarget: true },
    ];
    for (const step of steps) expect(() => assertRestoreStep('shop', step)).toThrow('system');
  });

  it('renames only from a staging collection, and never onto one', () => {
    expect(() =>
      assertRestoreStep('shop', { kind: 'rename', from: 'people', to: 'other', dropTarget: true }),
    ).toThrow();
    expect(() =>
      assertRestoreStep('shop', { kind: 'rename', from: STAGING, to: STAGING, dropTarget: true }),
    ).toThrow();
    expect(() =>
      assertRestoreStep('shop', { kind: 'rename', from: STAGING, to: 'people', dropTarget: true }),
    ).not.toThrow();
  });

  it('lets a restore create, index and drop ordinary collections', () => {
    for (const step of [
      { kind: 'create', name: 'a', options: NO_OPTIONS },
      { kind: 'index', name: 'a', index: NO_OPTIONS },
      { kind: 'drop', name: 'a' },
    ] as RestoreStep[]) {
      expect(() => assertRestoreStep('shop', step)).not.toThrow();
    }
  });
});
