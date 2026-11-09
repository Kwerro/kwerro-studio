// SPDX-License-Identifier: GPL-3.0-or-later

import { SYSTEM_COLLECTION_PREFIX } from '@burrowly/shared';

// Global in every runtime core runs in; core's types include neither DOM nor Node.
declare const TextEncoder: new () => { encode: (text: string) => Uint8Array };

/*
 * Whether a name typed for a new collection is one the server takes, and an
 * import may write into. The server's own rules, from its documentation:
 * not empty, no `$` and no null character, and the whole namespace at most
 * 255 bytes. `system.` collections belong to the server.
 */

/** The longest `database.collection` the server takes, in UTF-8 bytes. */
export const MAX_NAMESPACE_BYTES = 255;

export type CollectionNameProblem = 'empty' | 'invalid' | 'system' | 'tooLong';

const encoder = new TextEncoder();

/** What is wrong with a new collection's name; undefined when nothing is. */
export function checkCollectionName(
  database: string,
  collection: string,
): CollectionNameProblem | undefined {
  if (collection.length === 0) return 'empty';
  if (collection.includes('$') || collection.includes('\0')) return 'invalid';
  if (collection.startsWith(SYSTEM_COLLECTION_PREFIX)) return 'system';
  return encoder.encode(`${database}.${collection}`).length > MAX_NAMESPACE_BYTES
    ? 'tooLong'
    : undefined;
}
