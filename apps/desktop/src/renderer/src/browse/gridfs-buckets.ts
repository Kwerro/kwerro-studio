// SPDX-License-Identifier: GPL-3.0-or-later

/** A collection is a GridFS bucket's files when it is `<name>.files`; its name, else null. */
export function bucketOf(collection: string): string | null {
  return collection.endsWith('.files') && collection.length > '.files'.length
    ? collection.slice(0, -'.files'.length)
    : null;
}

/** The bucket a `<name>.files` or `<name>.chunks` collection belongs to, else null. */
export function bucketOfEither(collection: string): string | null {
  if (collection.endsWith('.chunks') && collection.length > '.chunks'.length) {
    return collection.slice(0, -'.chunks'.length);
  }
  return bucketOf(collection);
}
