// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { defaultConnectionForm } from '../connections/profile';
import { QUERY_TEXT_MAX_LENGTH } from '../query/query';
import { DEFAULT_SETTINGS } from '../app/settings';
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

describe('connection channels', () => {
  const profile = {
    name: 'Local',
    folder: '',
    color: 'none',
    readOnly: false,
    rememberHistory: true,
    editorMode: 'form',
    connection: defaultConnectionForm(),
  };

  it('accepts a new connection without an id', () => {
    const request = { profile, secrets: { password: 'p' } };
    expect(ipcContract['connections:save'].request.safeParse(request).success).toBe(true);
  });

  it.each([
    [
      'a client-set createdAt',
      { profile: { ...profile, createdAt: '2026-01-01T00:00:00Z' }, secrets: {} },
    ],
    ['a password inside the profile', { profile: { ...profile, password: 'p' }, secrets: {} }],
    ['an unknown secret kind', { profile, secrets: { apiKey: 'k' } }],
    ['missing secrets', { profile }],
  ])('rejects a save with %s', (_label, request) => {
    expect(ipcContract['connections:save'].request.safeParse(request).success).toBe(false);
  });

  it('requires a UUID to delete', () => {
    expect(ipcContract['connections:delete'].request.safeParse({ id: '../x' }).success).toBe(false);
  });
});

describe('browse channels', () => {
  const connectionId = '00000000-0000-4000-8000-000000000001';

  it('accepts a database listing request', () => {
    const { request } = ipcContract['browse:list-databases'];
    expect(request.safeParse({ connectionId }).success).toBe(true);
    expect(request.safeParse({ connectionId: 'not-a-uuid' }).success).toBe(false);
  });

  it.each([
    ['an empty database name', { connectionId, database: '' }],
    ['an over-long database name', { connectionId, database: 'd'.repeat(65) }],
    ['unknown extra keys', { connectionId, database: 'app', filter: {} }],
  ])('rejects a collection listing request with %s', (_label, payload) => {
    expect(ipcContract['browse:list-collections'].request.safeParse(payload).success).toBe(false);
  });

  it('accepts only known collection types in responses', () => {
    const { response } = ipcContract['browse:list-collections'];
    expect(response.safeParse({ collections: [{ name: 'v', type: 'view' }] }).success).toBe(true);
    expect(response.safeParse({ collections: [{ name: 'v', type: 'other' }] }).success).toBe(false);
  });
});

describe('document channels', () => {
  const base = {
    requestId: '00000000-0000-4000-8000-000000000002',
    connectionId: '00000000-0000-4000-8000-000000000001',
    database: 'shop',
    collection: 'orders',
  };
  const find = (overrides: Record<string, unknown>) =>
    ipcContract['browse:find'].request.safeParse({
      ...base,
      sort: [],
      skip: 0,
      limit: 50,
      ...overrides,
    }).success;

  it('accepts a page request with an ordered sort', () => {
    expect(
      find({
        sort: [
          ['2', -1],
          ['name', 1],
        ],
      }),
    ).toBe(true);
  });

  it.each([
    ['a limit of zero', { limit: 0 }],
    ['a limit above the page maximum', { limit: 1_001 }],
    ['a negative skip', { skip: -1 }],
    ['a fractional skip', { skip: 1.5 }],
    ['an operator as a sort field', { sort: [['$natural', 1]] }],
    ['a sort direction other than 1 or -1', { sort: [['name', 2]] }],
    [
      'a field sorted twice',
      {
        sort: [
          ['a', 1],
          ['a', -1],
        ],
      },
    ],
    ['a sort given as an object', { sort: { name: 1 } }],
    ['a query missing its projection', { query: { filter: '{}' } }],
    [
      'a query with sort text (sort travels as pairs)',
      { query: { filter: '', projection: '', sort: '' } },
    ],
    ['a parsed query instead of text', { query: { filter: { a: 1 }, projection: '' } }],
    [
      'an over-long filter',
      { query: { filter: 'x'.repeat(QUERY_TEXT_MAX_LENGTH + 1), projection: '' } },
    ],
  ])('rejects a page request with %s', (_label, overrides) => {
    expect(find(overrides)).toBe(false);
  });

  it('accepts a page request with a query', () => {
    expect(find({ query: { filter: '{ a: 1 }', projection: '' } })).toBe(true);
    expect(find({ query: { filter: 'x'.repeat(QUERY_TEXT_MAX_LENGTH), projection: '' } })).toBe(
      true,
    );
  });

  it('counts within a query’s skip and limit', () => {
    const { request } = ipcContract['browse:count'];
    const count = (query: unknown) =>
      request.safeParse({ ...base, type: 'collection', query }).success;
    expect(count({ filter: '{}', skip: 10, limit: 0 })).toBe(true);
    expect(count({ filter: '{}', skip: -1, limit: 0 })).toBe(false);
    expect(count({ filter: '{}', skip: 0, limit: 0.5 })).toBe(false);
    expect(count({ filter: '{}', projection: '', skip: 0, limit: 0 })).toBe(false);
  });

  it('requires a collection type to count', () => {
    const { request } = ipcContract['browse:count'];
    expect(request.safeParse({ ...base, type: 'view' }).success).toBe(true);
    expect(request.safeParse(base).success).toBe(false);
  });
});

describe('query channels', () => {
  const base = {
    requestId: '00000000-0000-4000-8000-000000000002',
    connectionId: '00000000-0000-4000-8000-000000000001',
    database: 'shop',
    collection: 'orders',
  };

  it('samples a schema by namespace only', () => {
    const { request } = ipcContract['query:sample-schema'];
    expect(request.safeParse(base).success).toBe(true);
    expect(request.safeParse({ ...base, size: 10 }).success).toBe(false);
    expect(request.safeParse({ ...base, requestId: 'x' }).success).toBe(false);
  });

  it('returns field names and type counts only', () => {
    const { response } = ipcContract['query:sample-schema'];
    const field = { path: 'a.b', count: 3, types: [{ type: 'string', count: 3 }] };
    expect(response.safeParse({ fields: [field], sampled: 3, truncated: false }).success).toBe(
      true,
    );
    const unknownType = { ...field, types: [{ type: 'text', count: 3 }] };
    expect(
      response.safeParse({ fields: [unknownType], sampled: 3, truncated: false }).success,
    ).toBe(false);
  });
});

describe('settings channels', () => {
  const set = ipcContract['settings:set'].request;

  it('accepts a change to some settings', () => {
    expect(set.safeParse({ theme: 'dark' }).success).toBe(true);
    expect(set.safeParse({ updates: { enabled: true }, crashes: { keep: false } }).success).toBe(
      true,
    );
  });

  it.each([
    ['nothing to change', {}],
    ['an unknown theme', { theme: 'purple' }],
    ['an unknown setting', { telemetry: true }],
    ['an unknown key inside a setting', { updates: { enabled: true, channel: 'beta' } }],
    ['a non-boolean switch', { crashes: { keep: 'yes' } }],
    ['a whole settings file', { ...DEFAULT_SETTINGS }],
  ])('refuses %s', (_label, payload) => {
    expect(set.safeParse(payload).success).toBe(false);
  });
});
