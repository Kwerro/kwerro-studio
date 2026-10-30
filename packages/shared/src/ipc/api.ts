// SPDX-License-Identifier: GPL-3.0-or-later

import type { AppInfo, PingRequest, PingResponse } from './contract';

/**
 * The narrow API the preload script exposes to the renderer as
 * `window.burrowly`. It deliberately offers named, typed functions rather
 * than a generic `invoke`, so the renderer can only reach channels we chose
 * to expose. Rejects with an `Error` carrying a user-safe message when the main
 * process refuses a call (`contextBridge` keeps only the message, not the class).
 */
export interface BurrowlyApi {
  app: {
    getInfo(): Promise<AppInfo>;
  };
  system: {
    ping(request: PingRequest): Promise<PingResponse>;
  };
}

/** The key under which the preload script exposes `BurrowlyApi`. */
export const BURROWLY_API_KEY = 'burrowly';
