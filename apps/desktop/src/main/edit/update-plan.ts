// SPDX-License-Identifier: GPL-3.0-or-later

import type { Document } from 'mongodb';
import type { BsonDocument, BsonValue, DocumentChange, PathSegment } from '@burrowly/core';
import { UserFacingError } from '../ipc/user-facing-error';
import { define, isIndexLike, QueryValueError, toDriverValue } from '../query/to-driver';

/** How one document is updated: which version it must still be, and what to change. */
export interface UpdatePlan {
  /** Matches the document by `_id`, only while every changed path still holds its old value. */
  filter: Document;
  /** Update operators, or a pipeline when field names rule out dotted paths. */
  update: Document | Document[];
}

/** The `$type` name of each BSON type, for comparing types exactly. */
const TYPE_ALIASES: Record<BsonValue['type'], string> = {
  document: 'object',
  array: 'array',
  string: 'string',
  boolean: 'bool',
  null: 'null',
  undefined: 'undefined',
  objectId: 'objectId',
  int32: 'int',
  int64: 'long',
  double: 'double',
  decimal128: 'decimal',
  date: 'date',
  binary: 'binData',
  regex: 'regex',
  timestamp: 'timestamp',
  minKey: 'minKey',
  maxKey: 'maxKey',
  code: 'javascript',
  symbol: 'symbol',
  dbPointer: 'dbPointer',
};

const typeAlias = (value: BsonValue): string =>
  value.type === 'code' && value.scope ? 'javascriptWithScope' : TYPE_ALIASES[value.type];

/** Whether a name can be one step of a dotted path in an update operator. */
const isPathName = (name: string): boolean =>
  name !== '' && !name.includes('.') && !name.startsWith('$');

/** Whether any document inside a value has a name update operators cannot set. */
function holdsUnusualNames(value: BsonValue): boolean {
  if (value.type === 'document') {
    return value.fields.some(([key, field]) => !isPathName(key) || holdsUnusualNames(field));
  }
  if (value.type === 'array') return value.items.some(holdsUnusualNames);
  return false;
}

/**
 * Whether a value holds a document whose field order Burrowly cannot know.
 * Documents reach main as JavaScript objects, which list integer-like names
 * (`"2"`) first whatever their stored order, so such a document cannot be
 * compared with the stored one exactly.
 */
export function holdsIntegerLikeNames(value: BsonValue): boolean {
  if (value.type === 'document') {
    if (value.fields.length > 1 && value.fields.some(([key]) => isIndexLike(key))) return true;
    return value.fields.some(([, field]) => holdsIntegerLikeNames(field));
  }
  if (value.type === 'array') return value.items.some(holdsIntegerLikeNames);
  return false;
}

export function unverifiable(): UserFacingError {
  return new UserFacingError(
    'WRITE_REFUSED',
    'This value holds field names that look like numbers, so Burrowly cannot check that ' +
      'nobody else changed it. Edit the fields inside it instead.',
  );
}

/** The driver value, or a refusal for the deprecated types the driver cannot send. */
export function driverValue(value: BsonValue): unknown {
  try {
    return toDriverValue(value);
  } catch (error: unknown) {
    if (!(error instanceof QueryValueError)) throw error;
    throw new UserFacingError(
      'WRITE_REFUSED',
      `This change involves a value of a deprecated type (${error.valueType}) that cannot be ` +
        'sent to the server. Leave that field as it is.',
    );
  }
}

/**
 * An expression for the value at a path of the document, or missing when the
 * path does not exist there. Each step checks the type first, so a document
 * that changed shape fails the comparison instead of the whole update.
 */
function valueAt(path: PathSegment[]): unknown {
  let expression: unknown = '$$ROOT';
  for (const segment of path) {
    const step =
      typeof segment === 'number'
        ? { $cond: [{ $isArray: ['$$v'] }, { $arrayElemAt: ['$$v', segment] }, '$$REMOVE'] }
        : {
            $cond: [
              { $eq: [{ $type: ['$$v'] }, 'object'] },
              { $getField: { field: { $literal: segment }, input: '$$v' } },
              '$$REMOVE',
            ],
          };
    expression = { $let: { vars: { v: expression }, in: step } };
  }
  return expression;
}

/** True while the value at the path is still exactly `before` (or still missing). */
function stillHolds(path: PathSegment[], before: BsonValue | undefined): unknown {
  if (before === undefined) return { $eq: [{ $type: [valueAt(path)] }, 'missing'] };
  if (holdsIntegerLikeNames(before)) throw unverifiable();
  const sameType = { $eq: [{ $type: ['$$v'] }, typeAlias(before)] };
  // `undefined` cannot be sent, but it has a single value: its type says it all.
  const condition =
    before.type === 'undefined'
      ? sameType
      : // $eq alone finds Int32 1 equal to Double 1.0, so the type is compared too.
        { $and: [sameType, { $eq: ['$$v', { $literal: driverValue(before) }] }] };
  return { $let: { vars: { v: valueAt(path) }, in: condition } };
}

function fieldOf(document: BsonDocument, name: string): BsonValue | undefined {
  return document.fields.find(([key]) => key === name)?.[1];
}

/** The changes widened to whole top-level fields, for when paths cannot be dotted. */
function topLevelChanges(
  original: BsonDocument,
  edited: BsonDocument,
  changes: DocumentChange[],
): DocumentChange[] {
  const names = [...new Set(changes.map((change) => String(change.path[0])))];
  return names.map((name): DocumentChange => {
    const before = fieldOf(original, name);
    const value = fieldOf(edited, name);
    if (value === undefined) {
      if (before === undefined) throw new Error('A removed field must have been there');
      return { kind: 'unset', path: [name], before };
    }
    return before === undefined
      ? { kind: 'set', path: [name], value }
      : { kind: 'set', path: [name], value, before };
  });
}

/**
 * The update that applies `changes` to the document with this `_id`, as a
 * compare-and-set: it matches only while every path it changes still holds
 * the value the user started from, so a change made meanwhile by someone
 * else is never overwritten. Paths elsewhere in the document may have
 * changed; those changes are kept.
 *
 * Changes are made at the deepest path that differs with `$set` and `$unset`.
 * Names that dotted paths cannot reach (with a `.`, starting with `$`, or
 * empty) widen the changes to whole top-level fields, written by a pipeline
 * with `$setField` and `$unsetField`.
 */
export function planUpdate(
  id: BsonValue,
  original: BsonDocument,
  edited: BsonDocument,
  changes: DocumentChange[],
): UpdatePlan {
  if (holdsIntegerLikeNames(id)) throw unverifiable();
  const dotted = changes.every(
    (change) =>
      change.path.every((segment) => typeof segment === 'number' || isPathName(segment)) &&
      (change.kind === 'unset' || !holdsUnusualNames(change.value)),
  );
  const applied = dotted ? changes : topLevelChanges(original, edited, changes);
  const filter = {
    _id: driverValue(id),
    $expr: { $and: applied.map((change) => stillHolds(change.path, change.before)) },
  };
  if (dotted) {
    const $set: Document = {};
    const $unset: Document = {};
    for (const change of applied) {
      const path = change.path.join('.');
      if (change.kind === 'set') define($set, path, driverValue(change.value));
      else define($unset, path, '');
    }
    return {
      filter,
      update: {
        ...(Object.keys($set).length > 0 && { $set }),
        ...(Object.keys($unset).length > 0 && { $unset }),
      },
    };
  }
  let replacement: unknown = '$$ROOT';
  for (const change of applied) {
    const field = { $literal: change.path[0] };
    replacement =
      change.kind === 'set'
        ? {
            $setField: {
              field,
              input: replacement,
              value: { $literal: driverValue(change.value) },
            },
          }
        : { $unsetField: { field, input: replacement } };
  }
  return { filter, update: [{ $replaceWith: replacement }] };
}
