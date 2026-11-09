// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type Document } from 'mongodb';
import {
  type SchemaAnalysisRequest,
  MAX_SCHEMA_FIELDS,
  SCHEMA_DISTINCT_LIMIT,
  SCHEMA_HISTOGRAM_BINS,
  SCHEMA_TOP_VALUES,
  SCHEMA_VALUE_TEXT,
  type FieldStats,
  type FieldType,
  type SchemaAnalysisResponse,
} from '@burrowly/shared';
import { aggregateRead } from '../aggregate/read-pipeline';
import type { ReadOperations } from '../browse/read-operations';
import type { Logger } from '../logger';
import { queryDocument } from './query-documents';
import { fieldType } from './schema-sampler';

/*
 * Schema analysis of sampled documents: for every path, how often it appears
 * and with which types, and what its values look like (the most common ones,
 * how many distinct, number and date ranges with a histogram, string and
 * array lengths). Values are shown to the user and never logged.
 *
 * Memory is bounded whatever the documents hold: at most 1,000 paths, 200
 * values counted and 1,000 told apart per path, 1,000 numbers kept per path
 * for its histogram (a reservoir, so every value has the same chance), each
 * value cut at 100 characters, and one budget for all of it, after which
 * only types are counted.
 */

/** Values counted for the most common ones, per path. */
const TRACKED_VALUES = 200;
/** Numbers or dates kept per path to draw its histogram from. */
const RESERVOIR = 1_000;
const MAX_DEPTH = 10;
/** The budget for value statistics across all paths, in (approximate) bytes. */
export const VALUE_BUDGET_BYTES = 32 * 1024 * 1024;

/** Types whose values are counted and told apart. */
const COUNTED: ReadonlySet<FieldType> = new Set([
  'string',
  'int',
  'long',
  'double',
  'decimal',
  'bool',
  'objectId',
  'date',
  'null',
  'timestamp',
]);
const NUMERIC: ReadonlySet<FieldType> = new Set(['int', 'long', 'double', 'decimal']);

interface Range {
  min: number;
  max: number;
  sum: number;
  n: number;
}

interface PathStats {
  count: number;
  types: Map<FieldType, number>;
  values: Map<string, { count: number; cut: boolean }>;
  distinct: Set<string>;
  distinctMore: boolean;
  numbers?: Range & { reservoir: number[]; seen: number };
  dates?: Range & { reservoir: number[]; seen: number };
  strings?: Range;
  arrays?: Range;
}

function grow(range: Range | undefined, value: number): Range {
  if (!range) return { min: value, max: value, sum: value, n: 1 };
  range.min = Math.min(range.min, value);
  range.max = Math.max(range.max, value);
  range.sum += value;
  range.n += 1;
  return range;
}

/** The value as canonical Extended JSON, cut: what the user sees and what tells values apart. */
function valueText(value: unknown): { text: string; cut: boolean } {
  const whole = BSON.EJSON.stringify(value === undefined ? null : value, { relaxed: false });
  return whole.length > SCHEMA_VALUE_TEXT
    ? { text: whole.slice(0, SCHEMA_VALUE_TEXT), cut: true }
    : { text: whole, cut: false };
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  // Int32, Double, Long and Decimal128 write their number as text.
  if (value && typeof value === 'object' && '_bsontype' in value) {
    const parsed = Number((value as { toString(): string }).toString());
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function isDocument(value: unknown): value is Record<string, unknown> {
  return fieldType(value) === 'object' && !(value as { _bsontype?: unknown })._bsontype;
}

export class SchemaAnalyzer {
  private readonly paths = new Map<string, PathStats>();
  private sampled = 0;
  private truncated = false;
  private budget = VALUE_BUDGET_BYTES;
  private valuesCut = false;
  /** A seeded generator, so the same sample gives the same histograms. */
  private seed = 0x2f6b_1d35;

  private random(): number {
    this.seed = (this.seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return this.seed / 2_147_483_648;
  }

  add(document: Document): void {
    this.sampled += 1;
    const seen = new Set<string>();
    this.walk(document, '', 1, seen);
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
      this.record(path, value, seen);
      if (isDocument(value)) this.walk(value, path, depth + 1, seen);
      else if (Array.isArray(value)) {
        for (const item of value) {
          // Documents in an array add their fields under its path, as MongoDB addresses them;
          // its other items are described under `path[]`.
          if (isDocument(item)) this.walk(item, path, depth + 1, seen);
          else this.record(`${path}[]`, item, seen);
        }
      }
    }
  }

  private stats(path: string): PathStats | undefined {
    let entry = this.paths.get(path);
    if (!entry) {
      if (this.paths.size >= MAX_SCHEMA_FIELDS) {
        this.truncated = true;
        return undefined;
      }
      entry = {
        count: 0,
        types: new Map(),
        values: new Map(),
        distinct: new Set(),
        distinctMore: false,
      };
      this.paths.set(path, entry);
    }
    return entry;
  }

  private record(path: string, value: unknown, seen: Set<string>) {
    const entry = this.stats(path);
    if (!entry) return;
    const type = fieldType(value);
    // A path and each of its types count once per document; values count each time.
    if (!seen.has(path)) {
      seen.add(path);
      entry.count += 1;
    }
    const typeKey = `${path}\u0000${type}`;
    if (!seen.has(typeKey)) {
      seen.add(typeKey);
      entry.types.set(type, (entry.types.get(type) ?? 0) + 1);
    }
    if (type === 'array' && Array.isArray(value)) entry.arrays = grow(entry.arrays, value.length);
    if (this.budget <= 0) {
      this.valuesCut = true;
      return;
    }
    if (type === 'string' && typeof value === 'string') {
      entry.strings = grow(entry.strings, value.length);
    }
    if (NUMERIC.has(type)) {
      const number = asNumber(value);
      if (number !== undefined && Number.isFinite(number)) {
        entry.numbers = this.sample(entry.numbers, number);
      }
    }
    if (type === 'date' && value instanceof Date && Number.isFinite(value.getTime())) {
      entry.dates = this.sample(entry.dates, value.getTime());
    }
    if (!COUNTED.has(type)) return;
    const { text, cut } = valueText(value);
    if (entry.distinct.size < SCHEMA_DISTINCT_LIMIT) {
      if (!entry.distinct.has(text)) {
        entry.distinct.add(text);
        this.budget -= text.length * 2 + 48;
      }
    } else if (!entry.distinct.has(text)) entry.distinctMore = true;
    const counted = entry.values.get(text);
    if (counted) counted.count += 1;
    else if (entry.values.size < TRACKED_VALUES) {
      entry.values.set(text, { count: 1, cut });
      this.budget -= text.length * 2 + 64;
    }
  }

  /** Keeps a range and a reservoir of values for the histogram. */
  private sample(
    range: (Range & { reservoir: number[]; seen: number }) | undefined,
    value: number,
  ): Range & { reservoir: number[]; seen: number } {
    const kept = range ?? { min: value, max: value, sum: 0, n: 0, reservoir: [], seen: 0 };
    grow(kept, value);
    kept.seen += 1;
    if (kept.reservoir.length < RESERVOIR) {
      kept.reservoir.push(value);
      this.budget -= 8;
    } else {
      const slot = Math.floor(this.random() * kept.seen);
      if (slot < RESERVOIR) kept.reservoir[slot] = value;
    }
    return kept;
  }

  result(): Omit<SchemaAnalysisResponse, 'duplicates' | 'stoppedBy'> {
    const fields = [...this.paths.entries()].map(([path, entry]): FieldStats => {
      const stats: FieldStats = {
        path,
        count: entry.count,
        types: [...entry.types.entries()]
          .map(([type, count]) => ({ type, count }))
          .sort((a, b) => b.count - a.count),
      };
      if (entry.values.size > 0) {
        stats.top = [...entry.values.entries()]
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, SCHEMA_TOP_VALUES)
          .map(([value, { count, cut }]) => ({ value, count, ...(cut && { cut }) }));
        stats.distinct = { count: entry.distinct.size, more: entry.distinctMore };
      }
      if (entry.numbers) stats.numbers = summary(entry.numbers);
      if (entry.dates) stats.dates = summary(entry.dates);
      if (entry.strings) stats.strings = lengths(entry.strings);
      if (entry.arrays) stats.arrays = lengths(entry.arrays);
      return stats;
    });
    fields.sort((a, b) => a.path.localeCompare(b.path));
    return { sampled: this.sampled, fields, truncated: this.truncated, valuesCut: this.valuesCut };
  }
}

function lengths(range: Range) {
  return { min: range.min, max: range.max, mean: range.sum / range.n };
}

/** A range with its histogram: equal-width bins from min to max, filled from the reservoir. */
function summary(range: Range & { reservoir: number[] }) {
  const { min, max } = range;
  const bins = SCHEMA_HISTOGRAM_BINS;
  const width = (max - min) / bins;
  const counts = Array.from({ length: max === min ? 1 : bins }, () => 0);
  for (const value of range.reservoir) {
    const at = max === min ? 0 : Math.min(bins - 1, Math.floor((value - min) / width));
    counts[at] = (counts[at] ?? 0) + 1;
  }
  return {
    min,
    max,
    mean: range.sum / range.n,
    histogram: counts.map((count, index) => ({
      from: max === min ? min : min + index * width,
      to: max === min ? max : index === counts.length - 1 ? max : min + (index + 1) * width,
      count,
    })),
    sampledForHistogram: range.reservoir.length,
  };
}

/** Server-side time limit of an analysis. */
const MAX_TIME_MS = 30_000;
/** BSON read before the analysis stops early, so a few huge documents cannot fill memory. */
const MAX_BYTES = 64 * 1024 * 1024;
/** Keeps BSON types apart (an Int64 stays an Int64), as browsing does. */
const PRESERVE_TYPES = {
  promoteValues: false,
  promoteLongs: false,
  promoteBuffers: false,
  bsonRegExp: true,
} as const;

/**
 * Samples a collection with `$sample` (after the filter, if any) and analyses
 * what comes back, within 30 s on the server and 64 MB read. `$sample` may
 * return a document twice; repeats are counted once and said. Runs through
 * `ReadOperations`, so `browse:cancel` stops it.
 */
export class SchemaAnalysisService {
  constructor(private readonly options: { operations: ReadOperations; logger: Logger }) {}

  analyze(request: SchemaAnalysisRequest): Promise<SchemaAnalysisResponse> {
    const { requestId, connectionId, database, collection, size } = request;
    return this.options.operations.run(
      'analyze_schema',
      connectionId,
      async (client, signal) => {
        const filter = request.filter ? queryDocument(request.filter, 'filter') : undefined;
        const cursor = aggregateRead(
          client.db(database).collection(collection),
          [...(filter ? [{ $match: filter }] : []), { $sample: { size } }],
          { ...PRESERVE_TYPES, maxTimeMS: MAX_TIME_MS, batchSize: 200, signal },
        );
        const analyzer = new SchemaAnalyzer();
        const ids = new Set<string>();
        let duplicates = 0;
        let bytes = 0;
        let stoppedBy: SchemaAnalysisResponse['stoppedBy'];
        try {
          for await (const raw of cursor) {
            const document = raw as Document;
            bytes += BSON.calculateObjectSize(document);
            const id = BSON.EJSON.stringify(document['_id'] ?? null, { relaxed: false });
            if (ids.has(id)) duplicates += 1;
            else {
              ids.add(id);
              analyzer.add(document);
            }
            if (bytes > MAX_BYTES) {
              stoppedBy = 'bytes';
              break;
            }
          }
        } finally {
          await cursor.close().catch(() => undefined);
        }
        const result = analyzer.result();
        if (!stoppedBy && result.sampled + duplicates < size) stoppedBy = 'end';
        this.options.logger.debug('query.schema_analyzed', {
          documents: result.sampled,
          fields: result.fields.length,
          duplicates,
          truncated: result.truncated,
          valuesCut: result.valuesCut,
        });
        return { ...result, duplicates, ...(stoppedBy && { stoppedBy }) };
      },
      requestId,
    );
  }
}
