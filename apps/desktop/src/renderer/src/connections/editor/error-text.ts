// SPDX-License-Identifier: GPL-3.0-or-later

import { t } from '../../i18n';
import type { FieldErrors } from '../editor-model';

/** The translated error for a field, if it has one. */
export function errorText(errors: FieldErrors, field: string): string | undefined {
  const key = errors[field];
  return key ? t(key) : undefined;
}
