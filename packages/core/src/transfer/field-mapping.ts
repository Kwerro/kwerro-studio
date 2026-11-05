// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonDocument, BsonValue } from '../ejson/value';
import { FileFormatError, type FilePosition } from './file-error';

/*
 * Moves fields as documents pass through an import or export. A dotted name
 * builds nesting. Mappings are compiled once into trees, so a row costs one
 * walk however many columns it has, and field names are only ever keys of
 * Maps and arrays: a name like `__proto__` is a name like any other.
 */

/** The longest dotted name a mapping may use. */
export const MAX_FIELD_PATH_LENGTH = 1024;
/** Nesting levels the server stores. */
export const MAX_FIELD_PATH_DEPTH = 100;

export type FieldPathProblemCode =
  | 'emptyName'
  | 'invalidName'
  | 'nameTooLong'
  | 'tooDeep'
  | 'duplicate'
  | 'conflict'
  | 'unknownColumn';

/** What is wrong with one name, by its place in the list. Never the name. */
export interface FieldPathProblem {
  index: number;
  code: FieldPathProblemCode;
}

interface PathNode {
  /** Set when a path ends here. */
  slot?: number;
  children: Map<string, PathNode>;
}

const newNode = (): PathNode => ({ children: new Map() });

function pathProblem(path: string): FieldPathProblemCode | undefined {
  if (path.length > MAX_FIELD_PATH_LENGTH) return 'nameTooLong';
  if (path.includes('\0')) return 'invalidName';
  const names = path.split('.');
  if (names.includes('')) return 'emptyName';
  return names.length > MAX_FIELD_PATH_DEPTH ? 'tooDeep' : undefined;
}

/** Adds a path to the tree; a code when it repeats, or lies inside, one already there. */
function addPath(root: PathNode, path: string, slot: number): FieldPathProblemCode | undefined {
  let node = root;
  for (const name of path.split('.')) {
    if (node.slot !== undefined) return 'conflict';
    let child = node.children.get(name);
    if (!child) {
      child = newNode();
      node.children.set(name, child);
    }
    node = child;
  }
  if (node.slot !== undefined) return 'duplicate';
  if (node.children.size > 0) return 'conflict';
  node.slot = slot;
  return undefined;
}

function pathTree(paths: readonly (string | null)[]) {
  const root = newNode();
  const problems: FieldPathProblem[] = [];
  paths.forEach((path, index) => {
    if (path === null) return;
    const code = pathProblem(path) ?? addPath(root, path, index);
    if (code) problems.push({ index, code });
  });
  return { root, problems };
}

/** What stops these names from being fields of one document. Null names are skipped. */
export function checkFieldPaths(paths: readonly (string | null)[]): FieldPathProblem[] {
  return pathTree(paths).problems;
}

/** A mapping that was never checked, or was changed since: nothing of it is used. */
export class FieldMappingError extends Error {
  constructor(readonly problems: readonly FieldPathProblem[]) {
    super('invalid field mapping');
    this.name = 'FieldMappingError';
  }
}

export function compilePaths(paths: readonly (string | null)[]): PathNode {
  const { root, problems } = pathTree(paths);
  if (problems.length > 0) throw new FieldMappingError(problems);
  return root;
}

type Field = [string, BsonValue];

/** The fields a tree builds from the values in its slots. Nesting with nothing in it is left out. */
export function buildFields(node: PathNode, values: readonly (BsonValue | undefined)[]): Field[] {
  const fields: Field[] = [];
  for (const [name, child] of node.children) {
    if (child.slot !== undefined) {
      const value = values[child.slot];
      if (value) fields.push([name, value]);
    } else {
      const nested = buildFields(child, values);
      if (nested.length > 0) fields.push([name, { type: 'document', fields: nested }]);
    }
  }
  return fields;
}

/** Takes a tree's fields out into its slots, and returns the fields left. */
function takeFields(
  fields: readonly Field[],
  node: PathNode,
  values: (BsonValue | undefined)[],
): Field[] {
  const rest: Field[] = [];
  for (const field of fields) {
    const [name, value] = field;
    const child = node.children.get(name);
    if (!child) {
      rest.push(field);
    } else if (child.slot !== undefined) {
      // A BSON file can repeat a key: only the first moves.
      if (values[child.slot]) rest.push(field);
      else values[child.slot] = value;
    } else if (value.type === 'document') {
      const left = takeFields(value.fields, child, values);
      if (left.length > 0 || value.fields.length === 0) {
        rest.push([name, { type: 'document', fields: left }]);
      }
    } else {
      rest.push(field);
    }
  }
  return rest;
}

/** Adds fields left in place to those moved, joining documents that share a name. */
function joinFields(moved: Field[], rest: readonly Field[], position: FilePosition): Field[] {
  if (rest.length === 0) return moved;
  const places = new Map(moved.map(([name], place) => [name, place]));
  for (const field of rest) {
    const [name, value] = field;
    const place = places.get(name);
    const mine = place === undefined ? undefined : moved[place]?.[1];
    if (place === undefined || !mine) {
      moved.push(field);
    } else if (mine.type === 'document' && value.type === 'document') {
      moved[place] = [
        name,
        { type: 'document', fields: joinFields(mine.fields, value.fields, position) },
      ];
    } else {
      throw new FileFormatError('fieldClash', position);
    }
  }
  return moved;
}

/** One field to move: to another name, or out of the document when `target` is null. */
export interface FieldMove {
  source: string;
  target: string | null;
}

/**
 * Applies a mapping to whole documents. Moved fields come first, in the
 * mapping's order, then every field it does not name, as it was. A source
 * path only follows documents, not arrays, and a key with a dot in it
 * cannot be named. A document whose other fields already hold a target
 * throws `FileFormatError`, for that document alone.
 */
export class DocumentFieldMapper {
  private readonly sources: PathNode;
  private readonly targets: PathNode;
  private readonly slots: number;

  constructor(moves: readonly FieldMove[]) {
    this.sources = compilePaths(moves.map(({ source }) => source));
    this.targets = compilePaths(moves.map(({ target }) => target));
    this.slots = moves.length;
  }

  apply(document: BsonDocument, position: FilePosition): BsonDocument {
    const values = new Array<BsonValue | undefined>(this.slots).fill(undefined);
    const rest = takeFields(document.fields, this.sources, values);
    const moved = buildFields(this.targets, values);
    return { type: 'document', fields: joinFields(moved, rest, position) };
  }
}
