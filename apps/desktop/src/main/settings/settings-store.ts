// SPDX-License-Identifier: GPL-3.0-or-later

import {
  DEFAULT_SETTINGS,
  SettingsFileSchema,
  applySettingsPatch,
  type Settings,
  type SettingsPatch,
} from '@burrowly/shared';
import { quarantineFile, readJsonFile, writeJsonFileAtomic } from '../connections/json-file';
import type { Logger } from '../logger';

export interface SettingsStoreOptions {
  /** `settings.json` in the app's user data folder. */
  file: string;
  logger: Logger;
  /** Called after settings change, with all of them, e.g. to switch the theme. */
  onChanged?: (settings: Settings) => void;
  now?: () => Date;
}

/**
 * The app's settings, in one JSON file main owns. A value that is not valid
 * falls back to its default on its own; a file that is not JSON at all is
 * moved aside and the defaults apply. Operations run one at a time. Logs only
 * which settings changed, never their values.
 */
export class SettingsStore {
  private data: Settings | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: SettingsStoreOptions) {}

  get(): Promise<Settings> {
    return this.serialised(() => this.load());
  }

  set(patch: SettingsPatch): Promise<Settings> {
    return this.serialised(async () => {
      const next = applySettingsPatch(await this.load(), patch);
      await writeJsonFileAtomic(this.options.file, next);
      this.data = next;
      this.options.logger.info('settings.changed', { keys: Object.keys(patch).sort() });
      this.options.onChanged?.(next);
      return next;
    });
  }

  private serialised<R>(task: () => Promise<R>): Promise<R> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<Settings> {
    if (this.data) return this.data;
    const { file, logger } = this.options;
    let raw: unknown;
    try {
      raw = await readJsonFile(file);
    } catch {
      await quarantineFile(file, (this.options.now ?? (() => new Date()))()).catch(() => undefined);
      logger.error('settings.file_unreadable');
      raw = undefined;
    }
    const parsed = raw === undefined ? undefined : SettingsFileSchema.safeParse(raw);
    if (parsed && !parsed.success) logger.warn('settings.file_invalid');
    this.data = parsed?.success ? parsed.data : { ...DEFAULT_SETTINGS };
    return this.data;
  }
}
