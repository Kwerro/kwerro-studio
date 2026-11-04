// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * How the prelude's own objects (a database, a collection, a cursor) show
 * as text. The symbol never reaches user code, so only these objects have it.
 */
export const SHELL_TEXT = Symbol('shellText');

export interface ShellObject {
  [SHELL_TEXT](): string;
}

export function isShellObject(value: unknown): value is ShellObject {
  return typeof value === 'object' && value !== null && SHELL_TEXT in value;
}
