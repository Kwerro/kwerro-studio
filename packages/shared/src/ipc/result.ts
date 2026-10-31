// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Every IPC reply is wrapped in a result envelope. Electron serialises thrown
 * errors poorly across the process boundary, so handlers never throw to the
 * renderer: they return `{ ok: false, error }` with a stable error code and a
 * user-safe message instead.
 */

export const ipcErrorCodes = [
  'INVALID_REQUEST',
  'INVALID_RESPONSE',
  'FORBIDDEN',
  'NOT_FOUND',
  'SECRET_STORAGE_UNAVAILABLE',
  'NOT_CONNECTED',
  'UNAUTHORIZED',
  'TIMEOUT',
  'CANCELLED',
  'UNAVAILABLE',
  'DATABASE_ERROR',
  'INVALID_QUERY',
  /** The connection is read-only; nothing was sent to the server. */
  'READ_ONLY',
  /** The document changed since it was read; nothing was overwritten. */
  'CONFLICT',
  /** The server refused a write (validation rules, a duplicate key, the collection's kind). */
  'WRITE_REFUSED',
  'INTERNAL',
] as const;
export type IpcErrorCode = (typeof ipcErrorCodes)[number];

export interface IpcError {
  code: IpcErrorCode;
  message: string;
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError };

export function ipcOk<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

export function ipcFail<T = never>(code: IpcErrorCode, message: string): IpcResult<T> {
  return { ok: false, error: { code, message } };
}

/** Thrown in the renderer when an IPC call resolves with `ok: false`. */
export class IpcCallError extends Error {
  readonly code: IpcErrorCode;

  constructor(error: IpcError) {
    super(error.message);
    this.name = 'IpcCallError';
    this.code = error.code;
  }
}
