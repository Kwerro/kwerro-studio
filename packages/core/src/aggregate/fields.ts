// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonDocument, BsonValue } from '../ejson/value';

/*
 * Which field paths each stage of a pipeline outputs, for autocomplete in
 * the stages after it. Worked out from the stages alone where that is
 * possible; undefined where it depends on the data, and then the fields of
 * the stage's preview fill in.
 */

/** Stages whose documents have the fields of their input. */
const PASS_THROUGH = new Set([
  '$match',
  '$sort',
  '$limit',
  '$skip',
  '$sample',
  '$redact',
  '$densify',
  '$fill',
  '$unionWith',
]);

const fieldsOf = (value: BsonValue | undefined): [string, BsonValue][] =>
  value?.type === 'document' ? value.fields : [];

function get(value: BsonValue | undefined, name: string): BsonValue | undefined {
  return fieldsOf(value).find(([key]) => key === name)?.[1];
}

const textOf = (value: BsonValue | undefined): string | undefined =>
  value?.type === 'string' ? value.value : undefined;

/** Whether a projection value leaves a field out: 0 or false. */
function excludes(value: BsonValue): boolean {
  if (value.type === 'boolean') return !value.value;
  if (value.type === 'int32' || value.type === 'int64' || value.type === 'double') {
    return Number(value.value) === 0;
  }
  if (value.type === 'decimal128') return Number(value.value) === 0;
  return false;
}

/** Whether a projection value keeps a field as it is: 1, true or another number. */
function includes(value: BsonValue): boolean {
  if (value.type === 'boolean') return value.value;
  return (
    (value.type === 'int32' ||
      value.type === 'int64' ||
      value.type === 'double' ||
      value.type === 'decimal128') &&
    Number(value.value) !== 0
  );
}

const within = (path: string, parent: string): boolean =>
  path === parent || path.startsWith(`${parent}.`);

/** The paths with `path` added, and every parent of it before it. */
function adding(paths: string[], path: string): string[] {
  const out = [...paths];
  const segments = path.split('.');
  for (let length = 1; length <= segments.length; length += 1) {
    const prefix = segments.slice(0, length).join('.');
    if (!out.includes(prefix)) out.push(prefix);
  }
  return out;
}

function addingAll(paths: string[], added: string[]): string[] {
  return added.reduce(adding, paths);
}

const removing = (paths: string[], removed: string[]): string[] =>
  paths.filter((path) => !removed.some((gone) => within(path, gone)));

/** Field names a stage adds, as `{ name: expression, … }` writes them. */
const keysOf = (value: BsonValue | undefined): string[] => fieldsOf(value).map(([key]) => key);

function project(body: BsonValue, input: string[] | undefined): string[] | undefined {
  const fields = fieldsOf(body);
  const exclusion = fields.some(([key, value]) => key !== '_id' && excludes(value));
  if (exclusion) {
    if (!input) return undefined;
    return removing(
      input,
      fields.filter(([, value]) => excludes(value)).map(([key]) => key),
    );
  }
  const idValue = get(body, '_id');
  let out: string[] = idValue && excludes(idValue) ? [] : ['_id'];
  for (const [key, value] of fields) {
    if (excludes(value)) continue;
    out = adding(out, key);
    if (includes(value) && input)
      out = addingAll(
        out,
        input.filter((path) => within(path, key)),
      );
  }
  return out;
}

/** `$replaceRoot`/`$replaceWith`: the fields under a `"$path"`, or of a document written out. */
function newRoot(root: BsonValue | undefined, input: string[] | undefined): string[] | undefined {
  const path = textOf(root);
  if (path?.startsWith('$') && !path.startsWith('$$')) {
    if (!input) return undefined;
    const prefix = `${path.slice(1)}.`;
    return input.filter((item) => item.startsWith(prefix)).map((item) => item.slice(prefix.length));
  }
  if (root?.type === 'document' && !keysOf(root).some((key) => key.startsWith('$'))) {
    return keysOf(root);
  }
  return undefined;
}

/** The field paths a stage outputs, given those of its input (undefined when unknown). */
export function stageOutputFields(
  stage: BsonDocument,
  input: string[] | undefined,
): string[] | undefined {
  const [operator, body] = stage.fields[0] ?? [];
  if (operator === undefined || body === undefined) return undefined;
  if (PASS_THROUGH.has(operator)) return input;
  switch (operator) {
    case '$addFields':
    case '$set':
      return input && addingAll(input, keysOf(body));
    case '$unset': {
      const names = body.type === 'array' ? body.items.map(textOf) : [textOf(body)];
      return (
        input &&
        removing(
          input,
          names.filter((name) => name !== undefined),
        )
      );
    }
    case '$project':
      return project(body, input);
    case '$group':
      return keysOf(body);
    case '$count': {
      const name = textOf(body);
      return name === undefined ? undefined : [name];
    }
    case '$sortByCount':
      return ['_id', 'count'];
    case '$bucket':
    case '$bucketAuto': {
      const output = get(body, 'output');
      return ['_id', ...(output ? keysOf(output) : ['count'])];
    }
    case '$facet':
      return keysOf(body);
    case '$lookup':
    case '$graphLookup': {
      const as = textOf(get(body, 'as'));
      return input && (as === undefined ? input : adding(input, as));
    }
    case '$unwind': {
      const index = textOf(get(body, 'includeArrayIndex'));
      return input && (index === undefined ? input : adding(input, index));
    }
    case '$geoNear': {
      const added = [textOf(get(body, 'distanceField')), textOf(get(body, 'includeLocs'))];
      return (
        input &&
        addingAll(
          input,
          added.filter((name) => name !== undefined),
        )
      );
    }
    case '$setWindowFields':
      return input && addingAll(input, keysOf(get(body, 'output')));
    case '$replaceRoot':
      return newRoot(get(body, 'newRoot'), input);
    case '$replaceWith':
      return newRoot(body, input);
    case '$out':
    case '$merge':
      return [];
    default:
      return undefined;
  }
}

/**
 * The fields each stage outputs, in order: the input of stage `n` is the
 * output of stage `n - 1`, and of the first stage, the collection's fields.
 */
export function pipelineFields(
  stages: BsonDocument[],
  collectionFields: string[],
): (string[] | undefined)[] {
  const out: (string[] | undefined)[] = [];
  let input: string[] | undefined = collectionFields;
  for (const stage of stages) {
    input = stageOutputFields(stage, input);
    out.push(input);
  }
  return out;
}
