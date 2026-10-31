// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonValue, PathSegment } from '@burrowly/core';
import type { MessageKey } from '../i18n';

/** For each action: not offered (undefined), allowed (null), or off with a reason. */
export type Rule = MessageKey | null | undefined;

export interface FieldRules {
  editValue: Rule;
  rename: Rule;
  remove: Rule;
  addField: Rule;
  addItem: Rule;
}

export interface FieldContext {
  /** Why in-place edits are off for the whole result, if they are. */
  editInline: MessageKey | null;
  /** Whether the document has an `_id` to be found by. */
  hasId: boolean;
  /** The collection's shard key fields; null when unknown. */
  shardKey: string[] | null;
  /** Where the row is in its document; empty for the document itself. */
  path: PathSegment[];
  value: BsonValue;
}

/** Whether a top-level field is part of the shard key (directly or through a dotted key). */
function inShardKey(shardKey: string[] | null, top: string): boolean {
  return (shardKey ?? []).some((key) => key === top || key.startsWith(`${top}.`));
}

/**
 * What can be done in place to one row of a document. The `_id` is changed
 * through the document editor, which asks for confirmation; shard key
 * fields are left alone, as the server refuses most changes to them.
 */
export function fieldRules({ editInline, hasId, shardKey, path, value }: FieldContext): FieldRules {
  const [top] = path;
  const blocked: MessageKey | null =
    editInline ??
    (hasId ? null : 'edit.off.noId') ??
    (top === '_id' ? 'edit.off.id' : null) ??
    (typeof top === 'string' && inShardKey(shardKey, top) ? 'edit.off.shardKey' : null);
  const last = path.at(-1);
  return {
    editValue: path.length > 0 ? blocked : undefined,
    rename: typeof last === 'string' ? blocked : undefined,
    remove: path.length > 0 ? blocked : undefined,
    addField: value.type === 'document' ? blocked : undefined,
    addItem: value.type === 'array' ? blocked : undefined,
  };
}
