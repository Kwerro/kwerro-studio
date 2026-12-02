// SPDX-License-Identifier: GPL-3.0-or-later

import { rm } from 'node:fs/promises';
import type { AppUpdater, UpdateInfo } from 'electron-updater';
import type { UpdateInstallRequest, UpdateInstallResponse, UpdateStatus } from '@kwerro/shared';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { fileSha512, verifyUpdateSignature } from './update-signature';

/** Releases are drafted by the release workflow on GitHub and published by hand. */
export const RELEASES = 'https://github.com/Kwerro/kwerro-studio/releases';

/** How often a build that checks for updates checks: once a day, the first time soon after start. */
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
export const FIRST_CHECK_AFTER_MS = 10_000;

/** What of electron-updater's AppUpdater the service uses. */
export type UpdaterLike = Pick<
  AppUpdater,
  | 'autoDownload'
  | 'autoInstallOnAppQuit'
  | 'allowDowngrade'
  | 'logger'
  | 'checkForUpdates'
  | 'downloadUpdate'
  | 'quitAndInstall'
  | 'on'
>;

/** Whether this build updates itself, and whether it can replace itself (not deb or rpm). */
export type UpdateSupport =
  | { supported: false; reason: 'development' | 'store' | 'not-a-release' }
  | { supported: true; canInstall: boolean };

export interface RunningWork {
  jobs: number;
  shells: number;
  streams: number;
}

export interface UpdateServiceOptions {
  /** Absent in builds that do not update themselves. */
  updater: UpdaterLike | null;
  support: UpdateSupport;
  /** The public half of the update key (PEM). */
  publicKeyPem: string;
  /** Fetches a release asset's text (the signature), over HTTPS. */
  fetchText: (url: string) => Promise<string>;
  running: () => RunningWork;
  /** Stops jobs, shell inputs and change streams before restarting. */
  stopRunning: () => void;
  send: (status: UpdateStatus) => void;
  logger: Logger;
  now?: () => Date;
  removeFile?: (path: string) => Promise<void>;
}

/** A file of the release as `latest*.yml` lists it. */
interface ReleaseFile {
  name: string;
  sha512: string;
}

/** The name a file is published under, from its address in `latest*.yml`; null if odd. */
function publishedName(url: string): string | null {
  const last = decodeURIComponent(url.split(/[?#]/)[0]!.split('/').pop() ?? '');
  return /^[\w.-]{1,200}$/.test(last) ? last : null;
}

/** Why a check or a download failed, from the error's code or its kind; never its words. */
export function updateErrorCode(error: unknown): 'OFFLINE' | 'NOT_FOUND' | 'FAILED' {
  const code = (error as { code?: unknown } | null)?.code;
  const text = error instanceof Error ? error.message : '';
  if (
    (typeof code === 'string' &&
      ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(code)) ||
    /net::ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|CONNECTION|NETWORK|TIMED_OUT)/.test(text)
  ) {
    return 'OFFLINE';
  }
  if (/\b404\b/.test(text)) return 'NOT_FOUND';
  return 'FAILED';
}

/**
 * Opt-in updates from GitHub Releases, through electron-updater. Nothing is
 * downloaded or installed without the user's say: a check finds a version, the
 * user downloads it, and Kwerro checks its Ed25519 signature before it may
 * be installed (on restart, or when the app quits). Never downgrades. Logs
 * only states and error codes.
 */
export class UpdateService {
  private status: UpdateStatus;
  private found: { version: string; files: ReleaseFile[] } | null = null;
  private timer: { first?: NodeJS.Timeout; every?: NodeJS.Timeout } = {};

  constructor(private readonly options: UpdateServiceOptions) {
    const { updater, support } = options;
    this.status = support.supported
      ? { state: 'idle' }
      : { state: 'unsupported', reason: support.reason };
    if (!support.supported || !updater) return;
    updater.autoDownload = false;
    // Only once the signature is checked: see download().
    updater.autoInstallOnAppQuit = false;
    updater.allowDowngrade = false;
    // Its logger writes addresses and paths of the cache; Kwerro logs states only.
    updater.logger = null;
    updater.on('update-available', (info: UpdateInfo) => this.onAvailable(info));
    updater.on('update-not-available', () =>
      this.set({ state: 'up-to-date', checkedAt: this.now().toISOString() }),
    );
    updater.on('download-progress', ({ percent }: { percent: number }) => {
      if (this.found) {
        this.set({
          state: 'downloading',
          version: this.found.version,
          percent: Math.min(100, Math.max(0, percent)),
        });
      }
    });
    // An EventEmitter without an 'error' listener throws; failures are handled where awaited.
    updater.on('error', () => undefined);
  }

  current(): UpdateStatus {
    return this.status;
  }

  /** Asks GitHub for a newer version. Does nothing while one is downloading or ready. */
  async check(): Promise<UpdateStatus> {
    const { state } = this.status;
    if (state === 'unsupported' || state === 'downloading' || state === 'ready') return this.status;
    this.set({ state: 'checking' });
    try {
      await this.updater().checkForUpdates();
      if (this.status.state === 'checking') {
        this.set({ state: 'up-to-date', checkedAt: this.now().toISOString() });
      }
    } catch (error: unknown) {
      this.fail(updateErrorCode(error));
    }
    return this.status;
  }

  /** Downloads the version found, then checks its signature; only then may it be installed. */
  async download(): Promise<UpdateStatus> {
    const { support } = this.options;
    const updater = this.updater();
    const found = this.found;
    if (this.status.state !== 'available' || !found || !support.supported || !support.canInstall) {
      throw new UserFacingError('INVALID_REQUEST', 'There is no update to download.');
    }
    this.set({ state: 'downloading', version: found.version, percent: 0 });
    let paths: string[];
    try {
      paths = await updater.downloadUpdate();
    } catch (error: unknown) {
      this.fail(updateErrorCode(error));
      return this.status;
    }
    if (await this.signed(found, paths)) {
      updater.autoInstallOnAppQuit = true;
      this.set({ state: 'ready', version: found.version });
    } else {
      const remove = this.options.removeFile ?? ((path: string) => rm(path, { force: true }));
      await Promise.all(paths.map((path) => remove(path).catch(() => undefined)));
      this.fail('BAD_SIGNATURE');
    }
    return this.status;
  }

  /** Restarts into the downloaded version, unless work is running and may not be stopped. */
  install({ stopRunning }: UpdateInstallRequest): UpdateInstallResponse {
    if (this.status.state !== 'ready') {
      throw new UserFacingError('INVALID_REQUEST', 'No update is ready to install.');
    }
    const running = this.options.running();
    if (running.jobs + running.shells + running.streams > 0) {
      if (!stopRunning) return { blocked: running };
      this.options.stopRunning();
    }
    this.options.logger.info('updates.installing');
    this.updater().quitAndInstall(false, true);
    return { ok: true };
  }

  /** Turns the daily check on or off (Settings); off means no request at all. */
  setEnabled(enabled: boolean): void {
    clearTimeout(this.timer.first);
    clearInterval(this.timer.every);
    this.timer = {};
    if (!enabled || !this.options.support.supported) return;
    this.timer.first = setTimeout(() => void this.check(), FIRST_CHECK_AFTER_MS);
    this.timer.every = setInterval(() => void this.check(), CHECK_EVERY_MS);
    this.timer.first.unref?.();
    this.timer.every.unref?.();
  }

  private onAvailable(info: UpdateInfo): void {
    const files = info.files.flatMap((file): ReleaseFile[] => {
      const name = publishedName(file.url);
      return name && typeof file.sha512 === 'string' ? [{ name, sha512: file.sha512 }] : [];
    });
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(info.version) || files.length === 0) {
      this.fail('FAILED');
      return;
    }
    this.found = { version: info.version, files };
    const { support } = this.options;
    this.set({
      state: 'available',
      version: info.version,
      releaseUrl: `${RELEASES}/tag/v${info.version}`,
      canInstall: support.supported && support.canInstall,
    });
  }

  /**
   * Whether a downloaded file is one the release lists (by its SHA-512) and
   * carries a valid signature for that name.
   */
  private async signed(found: { version: string; files: ReleaseFile[] }, paths: string[]) {
    for (const path of paths) {
      const sha512 = await fileSha512(path).catch(() => null);
      const file = found.files.find((candidate) => candidate.sha512 === sha512);
      if (!sha512 || !file) continue;
      let signature: string;
      try {
        signature = await this.options.fetchText(
          `${RELEASES}/download/v${found.version}/${file.name}.sig`,
        );
      } catch {
        return false;
      }
      return verifyUpdateSignature({
        fileName: file.name,
        sha512,
        signature,
        publicKeyPem: this.options.publicKeyPem,
      });
    }
    return false;
  }

  private updater(): UpdaterLike {
    if (!this.options.updater)
      throw new UserFacingError('INVALID_REQUEST', 'This build does not update.');
    return this.options.updater;
  }

  private fail(code: 'OFFLINE' | 'NOT_FOUND' | 'BAD_SIGNATURE' | 'FAILED'): void {
    this.options.logger.warn('updates.failed', { code });
    this.set({ state: 'error', code });
  }

  private set(status: UpdateStatus): void {
    this.status = status;
    this.options.send(status);
  }

  private now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }
}
