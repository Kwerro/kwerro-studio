// SPDX-License-Identifier: GPL-3.0-or-later

import type { JsonTokenKind } from '@burrowly/core';

/** Syntax colours for Extended JSON, from the theme tokens so dark mode follows. */
export const tokenClasses: Record<JsonTokenKind, string> = {
  key: 'text-primary',
  string: 'text-success',
  number: 'text-accent',
  literal: 'text-warning',
  punctuation: 'text-muted',
};
