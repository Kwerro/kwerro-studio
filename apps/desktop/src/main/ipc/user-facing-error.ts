// SPDX-License-Identifier: GPL-3.0-or-later

import type { IpcErrorCode } from '@burrowly/shared';

/**
 * An error whose message is written for the user. Services throw it for
 * expected failures; `createIpcHandler` passes its code and message to the
 * renderer instead of the generic INTERNAL error. The message must never
 * contain secrets, URIs or document contents.
 */
export class UserFacingError extends Error {
  readonly code: IpcErrorCode;

  constructor(code: IpcErrorCode, message: string) {
    super(message);
    this.name = 'UserFacingError';
    this.code = code;
  }
}
