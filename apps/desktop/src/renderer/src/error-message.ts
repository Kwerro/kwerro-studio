// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Electron prefixes errors rejected across IPC with
 * "Error invoking remote method '<channel>': ". Strip it so users see only
 * the user-safe message produced by the main process.
 */
export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']*':\s*(?:\w*Error:\s*)?/, '');
}
