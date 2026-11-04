// SPDX-License-Identifier: GPL-3.0-or-later

import { SHELL_TEXT } from './shell-text';

/*
 * What `passwordPrompt()` returns: a stand-in for a password that stays in
 * main. It holds an id, never the password. It is not data, so it cannot be
 * sent anywhere by accident; the user commands hand its id to main as their
 * `pwd`, and main swaps the password in as the last step.
 */

const SHOWN = '[password]';
/** How a command names its password, which main knows as SHELL_PASSWORD_FIELD. */
const PASSWORD_FIELD = '$burrowlyPassword';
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

/** A command as main takes it: a handle in its `pwd` becomes the id, which is data. */
export function commandWithPassword(command: object): object {
  const { pwd } = command as { pwd?: unknown };
  const id = pwd instanceof PasswordHandle ? ids.get(pwd) : undefined;
  return id === undefined ? command : { ...command, pwd: { [PASSWORD_FIELD]: id } };
}
