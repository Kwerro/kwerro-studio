// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON } from 'mongodb';
import {
  MAX_SCHEMA_FIELDS,
  type FieldType,
  type SampleSchemaRequest,
  type SampleSchemaResponse,
} from '@burrowly/shared';
import type { ReadOperations } from '../browse/read-operations';
import type { Logger } from '../logger';

/** Documents sampled for autocomplete. */
const SAMPLE_SIZE = 1_000;
/** Server-side time limit of a sample; autocomplete falls back to the page on screen. */
const SAMPLE_MAX_TIME_MS = 5_000;
/** BSON read before the sample stops early, so a few huge documents cannot fill memory. */
const SAMPLE_MAX_BYTES = 32 * 1024 * 1024;
/** Paths deeper than this are left out. */
const MAX_DEPTH = 10;

/** Keeps BSON types apart (an Int64 stays an Int64), as browsing does. */
const PRESERVE_TYPES = {
  promoteValues: false,
  promoteLongs: false,
  promoteBuffers: false,
  bsonRegExp: true,
} as const;

/** `$type` names for the driver's classes (`_bsontype`). */
const BSON_CLASS_TYPES: Readonly<Record<string, FieldType>> = {
  Int32: 'int',
  Long: 'long',
  Double: 'double',
  Decimal128: 'decimal',
  ObjectId: 'objectId',
  Binary: 'binData',
  BSONRegExp: 'regex',
  Timestamp: 'timestamp',
  MinKey: 'minKey',
  MaxKey: 'maxKey',
  BSONSymbol: 'symbol',
  DBRef: 'object',
};

/** The `$type` name of a value read with BSON types kept. */
export function fieldType(value: unknown): FieldType {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'double';
  if (typeof value === 'bigint') return 'long';
  if (value instanceof Date) return 'date';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') {
    const bsonType = (value as { _bsontype?: unknown })._bsontype;
    if (typeof bsonType === 'string') {
      if (bsonType === 'Code') {
        return (value as { scope?: unknown }).scope ? 'javascriptWithScope' : 'javascript';
      }
      return BSON_CLASS_TYPES[bsonType] ?? 'object';
    }
  }
  return 'object';
}

/** Whether a value is a plain sub-document (not a BSON class, date or array). */
function isDocument(value: unknown): value is Record<string, unknown> {
  return fieldType(value) === 'object' && !(value as { _bsontype?: unknown })._bsontype;
}

/**
 * Collects field paths and type counts from sampled documents. Nested
 * documents give dotted paths; array elements that are documents add their
 * fields under the array's path (`tags.name`), as MongoDB paths address them.
 * Only names and types are kept, never values.
 */
export class SchemaCollector {
  private readonly paths = new Map<string, { count: number; types: Map<FieldType, number> }>();
  private sampled = 0;
  private truncated = false;

  add(document: Record<string, unknown>): void {
    this.sampled += 1;
    const seen = new Set<string>();
    this.walk(document, '', 1, seen);
    for (const path of seen) {
      const entry = this.paths.get(path);
      if (entry) entry.count += 1;
    }
  }

  private walk(
    document: Record<string, unknown>,
    prefix: string,
    depth: number,
    seen: Set<string>,
  ) {
    if (depth > MAX_DEPTH) {
      this.truncated = true;
      return;
    }
    for (const [key, value] of Object.entries(document)) {
      const path = prefix ? `${prefix}.${key}` : key;
      this.record(path, fieldType(value), seen);
      if (isDocument(value)) {
        this.walk(value, path, depth + 1, seen);
      } else if (Array.isArray(value)) {
        for (const item of value) {
          if (isDocument(item)) this.walk(item, path, depth + 1, seen);
        }
      }
    }
  }

  private record(path: string, type: FieldType, seen: Set<string>): void {
    let entry = this.paths.get(path);
    if (!entry) {
      if (this.paths.size >= MAX_SCHEMA_FIELDS) {
        this.truncated = true;
        return;
      }
      entry = { count: 0, types: new Map() };
      this.paths.set(path, entry);
    }
    // A type counts once per document, like the path itself.
    const typeKey = `${path}\u0000${type}`;
    if (!seen.has(typeKey)) {
      seen.add(typeKey);
      entry.types.set(type, (entry.types.get(type) ?? 0) + 1);
    }
    seen.add(path);
  }

  result(): SampleSchemaResponse {
    const fields = [...this.paths.entries()]
      .map(([path, { count, types }]) => ({
        path,
        count,
        types: [...types.entries()]
          .map(([type, typeCount]) => ({ type, count: typeCount }))
          .sort((a, b) => b.count - a.count),
      }))
      .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
    return { fields, sampled: this.sampled, truncated: this.truncated };
  }
}

/**
 * Samples a collection's documents for autocomplete: `$sample` streamed in
 * batches, stopping at 1,000 documents or 32 MB, within 5 s on the server.
 * Runs through the shared `ReadOperations`, so `browse:cancel` stops it.
 */
export class SchemaSampler {
  constructor(private readonly options: { operations: ReadOperations; logger: Logger }) {}

  sample({
    requestId,
    connectionId,
    database,
    collection,
  }: SampleSchemaRequest): Promise<SampleSchemaResponse> {
    return this.options.operations.run(
      'sample_schema',
      connectionId,
      async (client, signal) => {
        const cursor = client
          .db(database)
          .collection(collection)
          .aggregate([{ $sample: { size: SAMPLE_SIZE } }], {
            ...PRESERVE_TYPES,
            maxTimeMS: SAMPLE_MAX_TIME_MS,
            batchSize: 100,
            signal,
          });
        const collector = new SchemaCollector();
        let bytes = 0;
        try {
          for await (const document of cursor) {
            collector.add(document);
            bytes += BSON.calculateObjectSize(document);
            if (bytes > SAMPLE_MAX_BYTES) break;
          }
        } finally {
          await cursor.close().catch(() => undefined);
        }
        const result = collector.result();
        this.options.logger.debug('query.schema_sampled', {
          documents: result.sampled,
          fields: result.fields.length,
          truncated: result.truncated,
        });
        return result;
      },
      requestId,
    );
  }
}
