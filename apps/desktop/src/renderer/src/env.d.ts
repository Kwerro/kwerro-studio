// SPDX-License-Identifier: GPL-3.0-or-later

import type { KwerroApi } from '@kwerro/shared';

declare global {
  interface Window {
    readonly kwerro: KwerroApi;
  }
}

export {};
