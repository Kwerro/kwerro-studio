// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { PING_MESSAGE_MAX_LENGTH, ipcContract, isIpcChannel } from './contract';

describe('ipcContract', () => {
  it('accepts a valid ping request', () => {
    const result = ipcContract['system:ping'].request.safeParse({ message: 'hello' });
    expect(result.success).toBe(true);
  });

  it.each([
    ['an empty message', { message: '' }],
    ['a non-string message', { message: 42 }],
    ['a missing message', {}],
    ['an over-long message', { message: 'x'.repeat(PING_MESSAGE_MAX_LENGTH + 1) }],
    ['unknown extra keys', { message: 'hi', extra: true }],
    ['a non-object payload', 'hello'],
  ])('rejects a ping request with %s', (_label, payload) => {
    expect(ipcContract['system:ping'].request.safeParse(payload).success).toBe(false);
  });

  it('accepts only undefined for app:get-info', () => {
    expect(ipcContract['app:get-info'].request.safeParse(undefined).success).toBe(true);
    expect(ipcContract['app:get-info'].request.safeParse({}).success).toBe(false);
  });
});

describe('isIpcChannel', () => {
  it('recognises declared channels only', () => {
    expect(isIpcChannel('system:ping')).toBe(true);
    expect(isIpcChannel('toString')).toBe(false);
    expect(isIpcChannel('system:unknown')).toBe(false);
    expect(isIpcChannel(undefined)).toBe(false);
  });
});
