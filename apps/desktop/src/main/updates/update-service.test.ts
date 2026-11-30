// SPDX-License-Identifier: GPL-3.0-or-later

import { EventEmitter } from 'node:events';
import { generateKeyPairSync, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdateStatus } from '@kwerro/shared';
import { makeLogger, useTempDir } from '../connections/test-helpers';
import { fileSha512, signedMessage } from './update-signature';
import {
  CHECK_EVERY_MS,
  FIRST_CHECK_AFTER_MS,
  RELEASES,
  UpdateService,
  updateErrorCode,
  type UpdaterLike,
  type UpdateServiceOptions,
} from './update-service';

const tempDir = useTempDir();
const keys = generateKeyPairSync('ed25519');
const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

/** A stand-in for electron-updater's AppUpdater: events and promises the test drives. */
class FakeUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  allowDowngrade = true;
  logger: unknown = console;
  checkForUpdates = vi.fn(() => Promise.resolve(null));
  downloadUpdate = vi.fn(() => Promise.resolve([] as string[]));
  quitAndInstall = vi.fn();
}

function make(overrides: Partial<UpdateServiceOptions> = {}) {
  const updater = new FakeUpdater();
  const sent: UpdateStatus[] = [];
  const logger = makeLogger();
  const options: UpdateServiceOptions = {
    updater: updater as unknown as UpdaterLike,
    support: { supported: true, canInstall: true },
    publicKeyPem,
    fetchText: vi.fn(() => Promise.reject(new Error('no signature'))),
    running: () => ({ jobs: 0, shells: 0, streams: 0 }),
    stopRunning: vi.fn(),
    send: (status) => sent.push(status),
    logger,
    now: () => new Date('2026-11-10T00:00:00Z'),
    removeFile: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
  return { service: new UpdateService(options), updater, sent, options, logger };
}

/** A downloaded update and the files latest.yml lists for it, signed or not. */
async function release(signWith: typeof keys.privateKey | null = keys.privateKey) {
  const dir = await tempDir();
  const path = join(dir, 'Kwerro-Studio-1.2.0-mac-universal.zip');
  writeFileSync(path, Buffer.alloc(10_000, 3));
  const sha512 = await fileSha512(path);
  const signature = signWith
    ? sign(null, signedMessage('Kwerro-Studio-1.2.0-mac-universal.zip', sha512), signWith).toString(
        'base64',
      )
    : '';
  const info = {
    version: '1.2.0',
    files: [{ url: 'Kwerro-Studio-1.2.0-mac-universal.zip', sha512 }],
  };
  return { path, info, signature };
}

afterEach(() => vi.useRealTimers());

describe('UpdateService', () => {
  it('takes over electron-updater: no download, install or downgrade on its own, no logger', () => {
    const { updater } = make();
    expect(updater).toMatchObject({
      autoDownload: false,
      autoInstallOnAppQuit: false,
      allowDowngrade: false,
      logger: null,
    });
  });

  it('says why a build does not update, and asks nothing', async () => {
    const { service, updater } = make({ support: { supported: false, reason: 'not-a-release' } });
    await expect(service.check()).resolves.toEqual({
      state: 'unsupported',
      reason: 'not-a-release',
    });
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    expect(updater.listenerCount('update-available')).toBe(0);
  });

  it('reports a newer version with its release page', async () => {
    const { service, updater, sent } = make();
    const { info } = await release();
    updater.checkForUpdates.mockImplementation(() => {
      updater.emit('update-available', info);
      return Promise.resolve(null);
    });
    await expect(service.check()).resolves.toEqual({
      state: 'available',
      version: '1.2.0',
      releaseUrl: `${RELEASES}/tag/v1.2.0`,
      canInstall: true,
    });
    expect(sent.map((status) => status.state)).toEqual(['checking', 'available']);
  });

  it('says it is up to date', async () => {
    const { service, updater } = make();
    updater.checkForUpdates.mockImplementation(() => {
      updater.emit('update-not-available', {});
      return Promise.resolve(null);
    });
    await expect(service.check()).resolves.toEqual({
      state: 'up-to-date',
      checkedAt: '2026-11-10T00:00:00.000Z',
    });
  });

  it('reports failures by code, never their words', async () => {
    const { service, updater, logger } = make();
    updater.checkForUpdates.mockRejectedValue(
      new Error('net::ERR_INTERNET_DISCONNECTED at https://example.test/secret?token=1'),
    );
    await expect(service.check()).resolves.toEqual({ state: 'error', code: 'OFFLINE' });
    expect(logger.warn).toHaveBeenCalledWith('updates.failed', { code: 'OFFLINE' });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toMatch(/example|token/);
    expect(updateErrorCode(new Error('HttpError: 404 Not Found'))).toBe('NOT_FOUND');
    expect(updateErrorCode(Object.assign(new Error('x'), { code: 'ENOTFOUND' }))).toBe('OFFLINE');
    expect(updateErrorCode('odd')).toBe('FAILED');
  });

  it('downloads only when asked, then allows installing once the signature checks', async () => {
    const { path, info, signature } = await release();
    const fetchText = vi.fn(() => Promise.resolve(`${signature}\n`));
    const { service, updater } = make({ fetchText });
    updater.checkForUpdates.mockImplementation(() => {
      updater.emit('update-available', info);
      return Promise.resolve(null);
    });
    await service.check();
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    updater.downloadUpdate.mockResolvedValue([path]);
    await expect(service.download()).resolves.toEqual({ state: 'ready', version: '1.2.0' });
    expect(fetchText).toHaveBeenCalledWith(
      `${RELEASES}/download/v1.2.0/Kwerro-Studio-1.2.0-mac-universal.zip.sig`,
    );
    expect(updater.autoInstallOnAppQuit).toBe(true);
  });

  it.each([
    ['signed with another key', () => generateKeyPairSync('ed25519').privateKey],
    ['not signed', () => null],
  ])('refuses and removes an update %s, which can never install', async (_label, key) => {
    const { path, info, signature } = await release(key());
    const removeFile = vi.fn(() => Promise.resolve());
    const { service, updater } = make({
      fetchText: () => (signature ? Promise.resolve(signature) : Promise.reject(new Error('404'))),
      removeFile,
    });
    updater.checkForUpdates.mockImplementation(() => {
      updater.emit('update-available', info);
      return Promise.resolve(null);
    });
    await service.check();
    updater.downloadUpdate.mockResolvedValue([path]);
    await expect(service.download()).resolves.toEqual({ state: 'error', code: 'BAD_SIGNATURE' });
    expect(removeFile).toHaveBeenCalledWith(path);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(() => service.install({ stopRunning: true })).toThrow();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('refuses a downloaded file the release does not list', async () => {
    const { info, signature } = await release();
    const other = join(await tempDir(), 'other.zip');
    writeFileSync(other, 'something else');
    const { service, updater } = make({ fetchText: () => Promise.resolve(signature) });
    updater.checkForUpdates.mockImplementation(() => {
      updater.emit('update-available', info);
      return Promise.resolve(null);
    });
    await service.check();
    updater.downloadUpdate.mockResolvedValue([other]);
    await expect(service.download()).resolves.toEqual({ state: 'error', code: 'BAD_SIGNATURE' });
  });

  it('only offers the release page where the app cannot replace itself (deb, rpm)', async () => {
    const { info } = await release();
    const { service, updater } = make({ support: { supported: true, canInstall: false } });
    updater.checkForUpdates.mockImplementation(() => {
      updater.emit('update-available', info);
      return Promise.resolve(null);
    });
    await expect(service.check()).resolves.toMatchObject({ state: 'available', canInstall: false });
    await expect(service.download()).rejects.toThrow();
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
  });

  it('waits for running work unless told to stop it, then restarts into the update', async () => {
    const { path, info, signature } = await release();
    let running = { jobs: 1, shells: 2, streams: 0 };
    const stopRunning = vi.fn();
    const { service, updater } = make({
      fetchText: () => Promise.resolve(signature),
      running: () => running,
      stopRunning,
    });
    updater.checkForUpdates.mockImplementation(() => {
      updater.emit('update-available', info);
      return Promise.resolve(null);
    });
    await service.check();
    updater.downloadUpdate.mockResolvedValue([path]);
    await service.download();
    expect(service.install({ stopRunning: false })).toEqual({ blocked: running });
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(service.install({ stopRunning: true })).toEqual({ ok: true });
    expect(stopRunning).toHaveBeenCalledOnce();
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
    running = { jobs: 0, shells: 0, streams: 0 };
  });

  it('checks soon after start and then daily, only while turned on', async () => {
    vi.useFakeTimers();
    const { service, updater } = make();
    service.setEnabled(true);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_AFTER_MS);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    service.setEnabled(false);
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 3);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });
});
