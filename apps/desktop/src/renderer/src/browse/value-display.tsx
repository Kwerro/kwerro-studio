// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonType, BsonValue } from '@burrowly/core';
import { cn } from '@burrowly/ui';
import { valueText } from './value-text';

const typeColors: Partial<Record<BsonType, string>> = {
  string: 'text-success',
  int32: 'text-accent-text',
  int64: 'text-accent-text',
  double: 'text-accent-text',
  decimal128: 'text-accent-text',
  boolean: 'text-warning',
  null: 'text-warning',
  undefined: 'text-warning',
  document: 'text-muted',
  array: 'text-muted',
};

/** Long values are cut for tooltips; the JSON view shows them whole. */
const TITLE_MAX = 1_000;

export function ValueText({ value, className }: { value: BsonValue; className?: string }) {
  const text = valueText(value);
  return (
    <span
      className={cn('truncate', typeColors[value.type] ?? 'text-primary', className)}
      title={text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX)}…` : text}
    >
      {text}
    </span>
  );
}
