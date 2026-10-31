// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';

/** BSON types by the names `$type` takes, which the editor also shows. */
export const fieldTypes = [
  'double',
  'string',
  'object',
  'array',
  'binData',
  'undefined',
  'objectId',
  'bool',
  'date',
  'null',
  'regex',
  'dbPointer',
  'javascript',
  'symbol',
  'javascriptWithScope',
  'int',
  'timestamp',
  'long',
  'decimal',
  'minKey',
  'maxKey',
] as const;
export type FieldType = (typeof fieldTypes)[number];

/** The most field paths a sample reports. */
export const MAX_SCHEMA_FIELDS = 1_000;

export const SampleSchemaRequestSchema = z.strictObject({
  requestId: RequestIdSchema,
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
});
export type SampleSchemaRequest = z.infer<typeof SampleSchemaRequestSchema>;

export const SchemaFieldSchema = z.object({
  /** A dotted path; array elements add no index (`tags.name`). */
  path: z.string().min(1).max(4_096),
  /** How many sampled documents have this path. */
  count: z.number().int().nonnegative(),
  /** How often each type was seen, most frequent first. */
  types: z
    .array(z.object({ type: z.enum(fieldTypes), count: z.number().int().nonnegative() }))
    .max(fieldTypes.length),
});
export type SchemaField = z.infer<typeof SchemaFieldSchema>;

/** Field names and types only: a sample never returns values. */
export const SampleSchemaResponseSchema = z.object({
  fields: z.array(SchemaFieldSchema).max(MAX_SCHEMA_FIELDS),
  /** How many documents were sampled. */
  sampled: z.number().int().nonnegative(),
  /** Some paths were left out (too many, or nested too deeply). */
  truncated: z.boolean(),
});
export type SampleSchemaResponse = z.infer<typeof SampleSchemaResponseSchema>;
