// SPDX-License-Identifier: GPL-3.0-or-later

import type { BurrowlyApi } from '@burrowly/shared';

declare global {
  interface Window {
    readonly burrowly: BurrowlyApi;
  }
}

export {};
