// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH } from './query';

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

/** How many documents an analysis samples: the user picks one. */
export const schemaSampleSizes = [100, 1_000, 10_000] as const;
export type SchemaSampleSize = (typeof schemaSampleSizes)[number];
/** The most common values listed per path. */
export const SCHEMA_TOP_VALUES = 10;
/** Distinct values are counted exactly up to this many per path. */
export const SCHEMA_DISTINCT_LIMIT = 1_000;
export const SCHEMA_HISTOGRAM_BINS = 20;
/** A value is shown as at most this many characters of Extended JSON. */
export const SCHEMA_VALUE_TEXT = 100;

/**
 * Analyses a sample of a collection's documents: types, how often each path
 * appears, and what its values look like. Values reach the renderer (which
 * shows documents anyway) and are never logged. Cancel with `browse:cancel`.
 */
export const SchemaAnalysisRequestSchema = z.strictObject({
  requestId: RequestIdSchema,
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
  size: z.union(schemaSampleSizes.map((size) => z.literal(size))),
  /** Only documents this filter (query text) matches are sampled. */
  filter: z.string().max(QUERY_TEXT_MAX_LENGTH).optional(),
});
export type SchemaAnalysisRequest = z.infer<typeof SchemaAnalysisRequestSchema>;

const RangeSchema = z.object({ min: z.number(), max: z.number(), mean: z.number() });
const HistogramSchema = RangeSchema.extend({
  histogram: z
    .array(z.object({ from: z.number(), to: z.number(), count: z.number().int().nonnegative() }))
    .max(SCHEMA_HISTOGRAM_BINS),
  /** How many values the histogram was drawn from (a fair sample of them all). */
  sampledForHistogram: z.number().int().nonnegative(),
});

export const FieldStatsSchema = SchemaFieldSchema.extend({
  top: z
    .array(
      z.object({
        /** Canonical Extended JSON, cut at SCHEMA_VALUE_TEXT characters. */
        value: z.string().max(SCHEMA_VALUE_TEXT),
        count: z.number().int().nonnegative(),
        cut: z.boolean().optional(),
      }),
    )
    .max(SCHEMA_TOP_VALUES)
    .optional(),
  /** Distinct values seen; `more` when there were more than SCHEMA_DISTINCT_LIMIT. */
  distinct: z.object({ count: z.number().int().nonnegative(), more: z.boolean() }).optional(),
  numbers: HistogramSchema.optional(),
  /** Milliseconds since the epoch. */
  dates: HistogramSchema.optional(),
  /** Lengths of its strings, and of its arrays. */
  strings: RangeSchema.optional(),
  arrays: RangeSchema.optional(),
});
export type FieldStats = z.infer<typeof FieldStatsSchema>;

export const SchemaAnalysisResponseSchema = z.object({
  sampled: z.number().int().nonnegative(),
  fields: z.array(FieldStatsSchema).max(MAX_SCHEMA_FIELDS),
  /** Some paths were left out: too many, or nested too deeply. */
  truncated: z.boolean(),
  /** The memory budget ran out: later values were not counted, only types. */
  valuesCut: z.boolean(),
  /** Documents `$sample` returned more than once, counted once. */
  duplicates: z.number().int().nonnegative(),
  /** Why it stopped before the size asked for, if it did. */
  stoppedBy: z.enum(['bytes', 'end']).optional(),
});
export type SchemaAnalysisResponse = z.infer<typeof SchemaAnalysisResponseSchema>;
