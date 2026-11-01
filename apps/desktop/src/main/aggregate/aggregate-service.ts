// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type AggregationCursor, type Document } from 'mongodb';
import { FIRST_STAGES } from '@burrowly/core';
import {
  PIPELINE_PREVIEW_SIZE,
  PIPELINE_SAMPLE_INPUT,
  type IpcParsedRequest,
  type PipelineCountResponse,
  type PipelinePreviewResponse,
  type PipelineRunResponse,
} from '@burrowly/shared';
import { numericCode, queryRejection, toBrowseError } from '../browse/browse-errors';
import { PRESERVE_TYPES } from '../browse/browse-service';
import type { OperationErrors, ReadOperations } from '../browse/read-operations';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { aggregateRead, readPipeline, type ReadPipeline } from './read-pipeline';

/** Server-side limit of one stage's preview. */
const PREVIEW_MAX_TIME_MS = 10_000;
/** Characters of Extended JSON after which a preview stops early (at least one document is sent). */
const PREVIEW_BUDGET = 4 * 1024 * 1024;
/** Server-side limit of one page of a whole run. */
const RUN_MAX_TIME_MS = 30_000;
/** Counting runs the whole pipeline again; give up early and show the count as unknown. */
const COUNT_MAX_TIME_MS = 5_000;
/** Characters of Extended JSON after which a page of a run stops early. */
const RUN_BUDGET = 16 * 1024 * 1024;
/** The server's code for a stage that needs more memory than it may use without disk. */
const NEEDS_DISK = 292;

/** What a pipeline says is wrong with it reaches the user; other failures map as reads do. */
export function toPipelineError(error: unknown): UserFacingError {
  if (numericCode(error) === NEEDS_DISK) {
    return new UserFacingError(
      'INVALID_QUERY',
      'This preview needs more memory than the server allows without using disk. Run the whole pipeline, which may use disk.',
    );
  }
  return queryRejection(error) ?? toBrowseError(error);
}

const PIPELINE_ERRORS: OperationErrors = { toError: toPipelineError, logPrefix: 'aggregate' };

export interface AggregateServiceOptions {
  operations: ReadOperations;
  logger: Logger;
  /** Server-side limit of a preview. */
  previewMaxTimeMs?: number;
  /** Size limit of a preview, in characters of Extended JSON. */
  previewBudget?: number;
  /** Server-side limit of a page of a whole run. */
  runMaxTimeMs?: number;
  /** Server-side limit of counting a run. */
  countMaxTimeMs?: number;
}

/**
 * Reads up to `size` documents of a cursor as canonical Extended JSON, and
 * whether more follow (the cursor reads one past `size` to know). Stops
 * early once the page grows past `budget` characters, after one document
 * at least. Closes the cursor.
 */
async function readPage(
  cursor: AggregationCursor,
  size: number,
  budget: number,
): Promise<PipelineRunResponse> {
  const documents: string[] = [];
  let length = 0;
  let hasMore = false;
  let truncatedBySize = false;
  try {
    for await (const document of cursor) {
      if (documents.length === size) {
        hasMore = true;
        break;
      }
      const json = BSON.EJSON.stringify(document, { relaxed: false });
      if (documents.length > 0 && length + json.length > budget) {
        hasMore = true;
        truncatedBySize = true;
        break;
      }
      documents.push(json);
      length += json.length;
    }
  } finally {
    await cursor.close().catch(() => undefined);
  }
  return { documents, hasMore, truncatedBySize };
}

/**
 * The stages of a preview: the pipeline, perhaps reading only the first
 * documents of the collection, then a limit one past what is shown. Stages
 * that must come first keep their place.
 */
export function previewStages(pipeline: ReadPipeline, sampleInput: boolean): Document[] {
  const stages = [...pipeline.stages];
  if (sampleInput) {
    const at = FIRST_STAGES.has(pipeline.operators[0] ?? '') ? 1 : 0;
    stages.splice(at, 0, { $limit: PIPELINE_SAMPLE_INPUT });
  }
  stages.push({ $limit: PIPELINE_PREVIEW_SIZE + 1 });
  return stages;
}

/**
 * Reads aggregation pipelines the user wrote: previews of a stage's output
 * and (later) whole runs. Only reads: pipelines that write are refused
 * before anything is sent, and go through WriteService instead.
 */
export class AggregateService {
  constructor(private readonly options: AggregateServiceOptions) {}

  /**
   * The first documents a pipeline outputs. Disk use stays off, so a
   * preview stays cheap; a stage that needs disk says so.
   */
  preview({
    requestId,
    connectionId,
    database,
    collection,
    pipeline: text,
    sampleInput,
  }: IpcParsedRequest<'aggregate:preview'>): Promise<PipelinePreviewResponse> {
    return this.options.operations.run(
      'pipeline_preview',
      connectionId,
      async (client, signal) => {
        const pipeline = readPipeline(text);
        const budget = this.options.previewBudget ?? PREVIEW_BUDGET;
        const cursor = aggregateRead(
          client.db(database).collection(collection),
          previewStages(pipeline, sampleInput),
          {
            ...PRESERVE_TYPES,
            maxTimeMS: this.options.previewMaxTimeMs ?? PREVIEW_MAX_TIME_MS,
            allowDiskUse: false,
            batchSize: PIPELINE_PREVIEW_SIZE + 1,
            signal,
          },
        );
        const page = await readPage(cursor, PIPELINE_PREVIEW_SIZE, budget);
        this.options.logger.debug('aggregate.previewed', {
          stages: pipeline.stages.length,
          documents: page.documents.length,
        });
        return page;
      },
      requestId,
      PIPELINE_ERRORS,
    );
  }

  /**
   * One page of what the whole pipeline outputs: the pipeline again, then
   * `$skip` and `$limit`. Unlike previews, a run may use disk, so a large
   * `$group` or `$sort` finishes instead of failing on the memory limit.
   */
  run({
    requestId,
    connectionId,
    database,
    collection,
    pipeline: text,
    skip,
    limit,
  }: IpcParsedRequest<'aggregate:run'>): Promise<PipelineRunResponse> {
    return this.options.operations.run(
      'pipeline_run',
      connectionId,
      async (client, signal) => {
        const pipeline = readPipeline(text);
        const stages = [
          ...pipeline.stages,
          ...(skip > 0 ? [{ $skip: skip }] : []),
          { $limit: limit + 1 },
        ];
        const cursor = aggregateRead(client.db(database).collection(collection), stages, {
          ...PRESERVE_TYPES,
          maxTimeMS: this.options.runMaxTimeMs ?? RUN_MAX_TIME_MS,
          allowDiskUse: true,
          batchSize: limit + 1,
          signal,
        });
        const page = await readPage(cursor, limit, RUN_BUDGET);
        this.options.logger.debug('aggregate.ran', {
          stages: pipeline.stages.length,
          documents: page.documents.length,
        });
        return page;
      },
      requestId,
      PIPELINE_ERRORS,
    );
  }

  /** How many documents the pipeline outputs; null once counting takes too long. */
  count({
    requestId,
    connectionId,
    database,
    collection,
    pipeline: text,
  }: IpcParsedRequest<'aggregate:count'>): Promise<PipelineCountResponse> {
    return this.options.operations.run(
      'pipeline_count',
      connectionId,
      async (client, signal) => {
        const pipeline = readPipeline(text);
        const cursor = aggregateRead(
          client.db(database).collection(collection),
          [...pipeline.stages, { $count: 'count' }],
          {
            maxTimeMS: this.options.countMaxTimeMs ?? COUNT_MAX_TIME_MS,
            allowDiskUse: true,
            signal,
          },
        );
        try {
          const [result] = (await cursor.toArray()) as { count?: unknown }[];
          return { count: Number(result?.count ?? 0) };
        } catch (error: unknown) {
          if (toPipelineError(error).code === 'TIMEOUT') return { count: null };
          throw error;
        } finally {
          await cursor.close().catch(() => undefined);
        }
      },
      requestId,
      PIPELINE_ERRORS,
    );
  }
}
