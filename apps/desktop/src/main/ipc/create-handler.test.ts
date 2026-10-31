// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '../logger';
import { createIpcHandler, type IpcHandler } from './create-handler';
import { createHandlers } from './handlers';
import { UserFacingError } from './user-facing-error';

const trusted = { senderUrl: 'file:///app/out/renderer/index.html' };

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makePing(handler?: IpcHandler<'system:ping'>, logger = makeLogger()) {
  const handlers = createHandlers({
    appInfo: {
      name: 'Burrowly',
      version: '0.0.0',
      platform: 'linux',
      arch: 'x64',
      versions: { node: '24.0.0' },
    },
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    connections: { list: vi.fn(), save: vi.fn(), delete: vi.fn() },
    openFile: vi.fn(),
    sessions: {
      test: vi.fn(),
      cancelTest: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      states: vi.fn(),
      authSupport: vi.fn(),
    },
    browse: {
      listDatabases: vi.fn(),
      listCollections: vi.fn(),
      find: vi.fn(),
      count: vi.fn(),
      cancel: vi.fn(),
      collectionStats: vi.fn(),
      listIndexes: vi.fn(),
      collectionOptions: vi.fn(),
    },
    schema: { sample: vi.fn() },
  });
  return createIpcHandler('system:ping', handler ?? handlers['system:ping'], {
    logger,
    isTrustedSender: (url) => url === trusted.senderUrl,
  });
}

describe('createIpcHandler', () => {
  it('runs the handler for a valid request from a trusted sender', async () => {
    await expect(makePing()(trusted, { message: 'hi' })).resolves.toEqual({
      ok: true,
      data: { message: 'pong: hi', receivedAt: '2026-01-01T00:00:00.000Z' },
    });
  });

  it('rejects untrusted senders without calling the handler', async () => {
    const handler = vi.fn();
    const result = await makePing(handler)(
      { senderUrl: 'https://evil.example' },
      { message: 'hi' },
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects invalid payloads and never logs the payload', async () => {
    const logger = makeLogger();
    const handler = vi.fn();
    const result = await makePing(handler, logger)(trusted, { message: 'secret', extra: 1 });
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    expect(handler).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('secret');
  });

  it('converts handler exceptions into an INTERNAL error', async () => {
    const result = await makePing(() => {
      throw new Error('boom');
    })(trusted, { message: 'hi' });
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
  });

  it('refuses responses that break the contract', async () => {
    const badHandler = (() => ({ message: 1 })) as unknown as IpcHandler<'system:ping'>;
    const result = await makePing(badHandler)(trusted, { message: 'hi' });
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_RESPONSE' } });
  });
});

describe('UserFacingError', () => {
  it('reaches the renderer with its own code and message', async () => {
    const logger = makeLogger();
    const result = await makePing(() => {
      throw new UserFacingError('NOT_FOUND', 'This connection no longer exists.');
    }, logger)(trusted, { message: 'hi' });
    expect(result).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'This connection no longer exists.' },
    });
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe('app:get-info handler', () => {
  it('normalises unknown platforms and missing versions', () => {
    const handlers = createHandlers({
      appInfo: {
        name: 'Burrowly',
        version: '1.2.3',
        platform: 'freebsd',
        arch: 'arm64',
        versions: { node: '24.0.0' },
      },
      now: () => new Date(),
      connections: { list: vi.fn(), save: vi.fn(), delete: vi.fn() },
      openFile: vi.fn(),
      sessions: {
        test: vi.fn(),
        cancelTest: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        states: vi.fn(),
        authSupport: vi.fn(),
      },
      browse: {
        listDatabases: vi.fn(),
        listCollections: vi.fn(),
        find: vi.fn(),
        count: vi.fn(),
        cancel: vi.fn(),
        collectionStats: vi.fn(),
        listIndexes: vi.fn(),
        collectionOptions: vi.fn(),
      },
      schema: { sample: vi.fn() },
    });
    expect(handlers['app:get-info'](undefined)).toMatchObject({
      platform: 'other',
      versions: { electron: 'unknown', chrome: 'unknown', node: '24.0.0' },
    });
  });
});
