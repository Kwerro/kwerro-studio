// SPDX-License-Identifier: GPL-3.0-or-later

import { en, type MessageKey } from './en';

/**
 * Minimal i18n layer: English only for now, but every string goes through
 * `t()` so adding locales later is a data change, not a refactor.
 */
const messages: Record<MessageKey, string> = en;

export function t(key: MessageKey, params?: Record<string, string>): string {
  const template = messages[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => params[name] ?? match);
}

export type { MessageKey };
