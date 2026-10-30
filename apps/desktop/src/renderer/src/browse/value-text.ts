// SPDX-License-Identifier: GPL-3.0-or-later

import { leafText, type BsonValue } from '@burrowly/core';
import { t, type MessageKey } from '../i18n';

/** The name of a BSON type as users know it, e.g. "Int64" or "ObjectId". */
export function typeLabel(value: BsonValue): string {
  return t(`type.${value.type}` as MessageKey);
}

/** One-line text for any value; documents and arrays are summarised by size. */
export function valueText(value: BsonValue): string {
  if (value.type === 'document') {
    const count = String(value.fields.length);
    return t(value.fields.length === 1 ? 'value.field' : 'value.fields', { count });
  }
  if (value.type === 'array') {
    const count = String(value.items.length);
    return t(value.items.length === 1 ? 'value.item' : 'value.items', { count });
  }
  return leafText(value);
}
