// SPDX-License-Identifier: GPL-3.0-or-later

import type { QueryPart } from '@burrowly/core';
import type { SchemaField } from '@burrowly/shared';

/** What one editor completes from: the kind of text, its collection, and known fields. */
export interface CompletionSource {
  kind: QueryPart | 'script' | 'stage' | 'pipeline';
  /** For a pipeline stage: its operator, such as `$group`. */
  operator?: string;
  /**
   * For a whole pipeline: the fields of the input of its stage at `stage`,
   * counting the stages that are not commented out. Without it, `fields`.
   */
  fieldsAtStage?: (stage: number) => { fields: SchemaField[]; sampled: number };
  collection: string;
  fields: SchemaField[];
  /** Documents the fields come from; 0 when they come from the page on screen. */
  sampled: number;
  /** Collections of the tab's database, offered after `db.`. */
  collections: string[];
  /** Fields of another collection of the database (sampled once, then cached). */
  fieldsFor?: (collection: string) => Promise<{ fields: SchemaField[]; sampled: number }>;
}

/*
 * Monaco has one completion provider per language, so each editor registers
 * its source here under its model's URI, and the provider looks it up.
 */
const sources = new Map<string, () => CompletionSource | undefined>();

/** Registers an editor's source; returns a function that removes it. */
export function registerCompletionSource(
  modelUri: string,
  source: () => CompletionSource | undefined,
): () => void {
  sources.set(modelUri, source);
  return () => {
    if (sources.get(modelUri) === source) sources.delete(modelUri);
  };
}

export function completionSourceFor(modelUri: string): CompletionSource | undefined {
  return sources.get(modelUri)?.();
}
