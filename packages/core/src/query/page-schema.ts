// SPDX-License-Identifier: GPL-3.0-or-later

import type { FieldType, SchemaField } from '@burrowly/shared';
import type { BsonValue } from '../ejson/value';

const TYPE_NAMES: Record<BsonValue['type'], FieldType> = {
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

/** The `$type` name of a value read from canonical Extended JSON. */
export function fieldTypeOf(value: BsonValue): FieldType {
  if (value.type === 'code' && value.scope) return 'javascriptWithScope';
  return TYPE_NAMES[value.type];
}

/**
 * Field paths and types of documents already on screen, in the same shape
 * as a schema sample, for autocomplete before (or without) one. Paths
 * follow the sample's rules: dotted for nested documents, array elements
 * adding their fields under the array's path.
 */
export function schemaOfDocuments(documents: BsonValue[], maxDepth = 10): SchemaField[] {
  const paths = new Map<string, { count: number; types: Map<FieldType, number> }>();
  for (const document of documents) {
    const seen = new Set<string>();
    const walk = (value: BsonValue, prefix: string, depth: number) => {
      if (value.type !== 'document' || depth > maxDepth) return;
      for (const [key, field] of value.fields) {
        const path = prefix ? `${prefix}.${key}` : key;
        const type = fieldTypeOf(field);
        let entry = paths.get(path);
        if (!entry) {
          entry = { count: 0, types: new Map() };
          paths.set(path, entry);
        }
        const typeKey = `${path}\u0000${type}`;
        if (!seen.has(typeKey)) {
          seen.add(typeKey);
          entry.types.set(type, (entry.types.get(type) ?? 0) + 1);
        }
        if (!seen.has(path)) {
          seen.add(path);
          entry.count += 1;
        }
        if (field.type === 'document') walk(field, path, depth + 1);
        if (field.type === 'array') {
          for (const item of field.items) walk(item, path, depth + 1);
        }
      }
    };
    walk(document, '', 1);
  }
  return [...paths.entries()]
    .map(([path, { count, types }]) => ({
      path,
      count,
      types: [...types.entries()]
        .map(([type, typeCount]) => ({ type, count: typeCount }))
        .sort((a, b) => b.count - a.count),
    }))
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
}
