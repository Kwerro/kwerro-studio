// SPDX-License-Identifier: GPL-3.0-or-later

import { TooLarge, isPlainObject, toCanonical } from './ejson';
import { planVerbosity, type Verbosity } from './explain';
import { CUT_SHORT, inspect } from './inspect';

/*
 * How an input's value reaches the output. Data goes as canonical Extended
 * JSON with its shape, so the output can show documents in the tree and JSON
 * views with every BSON type kept. A list of documents too large to send is
 * cut at a document, and says how many it shows. Anything that is not data,
 * or data too large even so, goes as text.
 */

export type Display =
  | {
      type: 'data';
      shape: 'document' | 'documents' | 'value';
      ejson: string;
      shown?: number;
      total?: number;
      /** A cursor's documents, with more for `it`. */
      more?: boolean;
      /** A plan from `explain`, shown in the plan view. */
      explain?: Verbosity;
    }
  | { type: 'text'; text: string };

function asText(value: unknown, limit: number): Display {
  return { type: 'text', text: inspect(value, limit - CUT_SHORT.length) };
}

function documentsOf(value: unknown[], limit: number): Display | undefined {
  const parts: string[] = [];
  let used = 2;
  for (const item of value) {
    let part: string;
    try {
      part = toCanonical(item, limit - used - 1);
    } catch (error: unknown) {
      if (!(error instanceof TooLarge)) throw error;
      break;
    }
    parts.push(part);
    used += part.length + 1;
  }
  if (parts.length === 0) return undefined;
  const ejson = `[${parts.join(',')}]`;
  return parts.length === value.length
    ? { type: 'data', shape: 'documents', ejson }
    : { type: 'data', shape: 'documents', ejson, shown: parts.length, total: value.length };
}

export function displayOf(value: unknown, limit: number): Display {
  try {
    if (Array.isArray(value) && value.length > 0 && value.every(isPlainObject)) {
      return documentsOf(value, limit) ?? asText(value, limit);
    }
    const ejson = toCanonical(value, limit);
    if (!isPlainObject(value)) return { type: 'data', shape: 'value', ejson };
    const explain = planVerbosity(value);
    return { type: 'data', shape: 'document', ejson, ...(explain && { explain }) };
  } catch (error: unknown) {
    // QuickJS's own errors (out of memory, interrupted, stack overflow) end the evaluation.
    if (error instanceof Error && error.name === 'InternalError') throw error;
    // Not data (NotData), too large (TooLarge), or a getter that threw: show it as text.
    return asText(value, limit);
  }
}
