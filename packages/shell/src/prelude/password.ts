// SPDX-License-Identifier: GPL-3.0-or-later

import { SHELL_TEXT } from './shell-text';

/*
 * What `passwordPrompt()` returns: a stand-in for a password that stays in
 * main. It holds an id, never the password. It is not data, so it cannot be
 * sent anywhere by accident; the user commands hand its id to main as their
 * `pwd`, and main swaps the password in as the last step.
 */

const SHOWN = '[password]';
const ids = new WeakMap<PasswordHandle, string>();

export class PasswordHandle {
  [SHELL_TEXT](): string {
    return SHOWN;
  }

  toString(): string {
    return SHOWN;
  }

  toJSON(): string {
    return SHOWN;
  }
}

export function passwordHandle(id: string): PasswordHandle {
  const handle = new PasswordHandle();
  ids.set(handle, id);
  return Object.freeze(handle);
}

/** The id of a handle `passwordPrompt()` returned; undefined for anything else. */
export function passwordHandleId(value: unknown): string | undefined {
  return value instanceof PasswordHandle ? ids.get(value) : undefined;
}
