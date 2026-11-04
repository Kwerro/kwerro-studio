// SPDX-License-Identifier: GPL-3.0-or-later

import { UserFacingError } from '../ipc/user-facing-error';

/*
 * `passwordPrompt()`'s window: main opens it and is the only place its answer
 * goes, so a password never passes through the main renderer or the shell's
 * process. One is open at a time, which is also how an answer finds the
 * prompt it belongs to.
 *
 * A prompt ends with a password, or with nothing: Cancel, the window closed,
 * or the input's signal (Stop, the time limit, the tab closed, a host that
 * ended). Whatever ends it closes the window, dropping what was typed.
 */

/** The part of a window a prompt needs; a BrowserWindow in the app. */
export interface PromptWindow {
  once(event: 'closed', listener: () => void): unknown;
  isDestroyed(): boolean;
  destroy(): void;
}

export class PasswordPrompts {
  private finish: ((password: string | undefined) => void) | undefined;

  constructor(private readonly open: (title: string) => PromptWindow) {}

  /** Asks for a password; undefined when none was given. */
  ask(title: string, signal: AbortSignal): Promise<string | undefined> {
    if (signal.aborted) return Promise.resolve(undefined);
    if (this.finish) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'Another password prompt is open. Answer or cancel it first.',
      );
    }
    const window = this.open(title);
    return new Promise((resolve) => {
      const finish = (password: string | undefined): void => {
        if (this.finish !== finish) return;
        this.finish = undefined;
        signal.removeEventListener('abort', ended);
        if (!window.isDestroyed()) window.destroy();
        resolve(password);
      };
      const ended = (): void => finish(undefined);
      this.finish = finish;
      signal.addEventListener('abort', ended, { once: true });
      window.once('closed', ended);
    });
  }

  /** The prompt window's answer; false when nothing waits for one. */
  answer(password: string): { accepted: boolean } {
    if (!this.finish) return { accepted: false };
    this.finish(password);
    return { accepted: true };
  }
}
