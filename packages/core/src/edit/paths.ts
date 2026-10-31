// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonDocument, BsonValue } from '../ejson/value';
import type { PathSegment } from './diff';

/*
 * Changes to one place in a document, by path: a field name in a document,
 * a position in an array. Each returns a new document and leaves the one it
 * was given untouched, so the version the user started from stays intact.
 */

/** The value at a path, or undefined when the path does not exist. */
export function valueAt(value: BsonValue, path: PathSegment[]): BsonValue | undefined {
  let current: BsonValue | undefined = value;
  for (const segment of path) {
    if (current?.type === 'document' && typeof segment === 'string') {
      current = current.fields.find(([key]) => key === segment)?.[1];
    } else if (current?.type === 'array' && typeof segment === 'number') {
      current = current.items[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Replaces the container at `path` by what `change` makes of it. */
function updateAt(
  value: BsonValue,
  path: PathSegment[],
  change: (container: BsonValue) => BsonValue,
): BsonValue {
  const [segment, ...rest] = path;
  if (segment === undefined) return change(value);
  if (value.type === 'document' && typeof segment === 'string') {
    const at = value.fields.findIndex(([key]) => key === segment);
    if (at === -1) throw new Error('No such field');
    const fields = [...value.fields];
    fields[at] = [segment, updateAt((fields[at] as [string, BsonValue])[1], rest, change)];
    return { type: 'document', fields };
  }
  if (value.type === 'array' && typeof segment === 'number') {
    const item = value.items[segment];
    if (item === undefined) throw new Error('No such item');
    const items = [...value.items];
    items[segment] = updateAt(item, rest, change);
    return { type: 'array', items };
  }
  throw new Error('No such path');
}

function splitPath(path: PathSegment[]): [PathSegment[], PathSegment] {
  const last = path.at(-1);
  if (last === undefined) throw new Error('The path is empty');
  return [path.slice(0, -1), last];
}

function asDocument(value: BsonValue): BsonDocument {
  if (value.type !== 'document') throw new Error('Not a document');
  return value;
}

/** Sets the value of an existing field or array item, keeping its position. */
export function setValueAt(
  document: BsonDocument,
  path: PathSegment[],
  value: BsonValue,
): BsonDocument {
  const [parent, last] = splitPath(path);
  return asDocument(
    updateAt(document, parent, (container) => {
      if (container.type === 'document' && typeof last === 'string') {
        if (!container.fields.some(([key]) => key === last)) throw new Error('No such field');
        return {
          type: 'document',
          fields: container.fields.map(([key, field]) => [key, key === last ? value : field]),
        };
      }
      if (container.type === 'array' && typeof last === 'number') {
        if (last < 0 || last >= container.items.length) throw new Error('No such item');
        return {
          type: 'array',
          items: container.items.map((item, i) => (i === last ? value : item)),
        };
      }
      throw new Error('No such path');
    }),
  );
}

/** Removes a field, or an array item (the items after it move up). */
export function removeAt(document: BsonDocument, path: PathSegment[]): BsonDocument {
  const [parent, last] = splitPath(path);
  return asDocument(
    updateAt(document, parent, (container) => {
      if (container.type === 'document' && typeof last === 'string') {
        return { type: 'document', fields: container.fields.filter(([key]) => key !== last) };
      }
      if (container.type === 'array' && typeof last === 'number') {
        return { type: 'array', items: container.items.filter((_, i) => i !== last) };
      }
      throw new Error('No such path');
    }),
  );
}

/** Whether a document at `path` already has a field with this name. */
export function hasField(document: BsonDocument, path: PathSegment[], name: string): boolean {
  const container = valueAt(document, path);
  return container?.type === 'document' && container.fields.some(([key]) => key === name);
}

/** Renames a field where it stands. Throws if the new name is taken. */
export function renameAt(document: BsonDocument, path: PathSegment[], name: string): BsonDocument {
  const [parent, last] = splitPath(path);
  if (last === name) return document;
  if (hasField(document, parent, name)) throw new Error('The name is taken');
  return asDocument(
    updateAt(document, parent, (container) => {
      if (container.type !== 'document' || typeof last !== 'string') throw new Error('Not a field');
      return {
        type: 'document',
        fields: container.fields.map(([key, field]) => [key === last ? name : key, field]),
      };
    }),
  );
}

/** Adds a field at the end of the document at `path`. Throws if the name is taken. */
export function addField(
  document: BsonDocument,
  path: PathSegment[],
  name: string,
  value: BsonValue,
): BsonDocument {
  if (hasField(document, path, name)) throw new Error('The name is taken');
  return asDocument(
    updateAt(document, path, (container) => {
      if (container.type !== 'document') throw new Error('Not a document');
      return { type: 'document', fields: [...container.fields, [name, value]] };
    }),
  );
}

/** Adds an item at the end of the array at `path`. */
export function appendItem(
  document: BsonDocument,
  path: PathSegment[],
  value: BsonValue,
): BsonDocument {
  return asDocument(
    updateAt(document, path, (container) => {
      if (container.type !== 'array') throw new Error('Not an array');
      return { type: 'array', items: [...container.items, value] };
    }),
  );
}
