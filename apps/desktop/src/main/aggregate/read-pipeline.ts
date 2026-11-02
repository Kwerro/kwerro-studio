// SPDX-License-Identifier: GPL-3.0-or-later

import type { AggregateOptions, AggregationCursor, Collection, Db, Document } from 'mongodb';
import {
  mentionsWriteStage,
  parsePipeline,
  stageOperator,
  type BsonDocument,
  type ParsedStage,
} from '@burrowly/core';
import { UserFacingError } from '../ipc/user-facing-error';
import { position } from '../query/query-documents';
import { QueryValueError, toDriverDocument } from '../query/to-driver';

/*
 * The one way a pipeline the user wrote reaches the server as a read. A
 * pipeline that writes ($out, $merge) is refused here, before any network
 * call; writes go through WriteService, which checks for read-only
 * connections and asks first. An ESLint rule allows `.aggregate()` with a
 * pipeline that is not written out in the code only here and in main/edit.
 */

/** Stages a read cannot run: they write, or (a change stream) never end. */
const NOT_READS = new Set(['$out', '$merge', '$changeStream']);

/** A pipeline checked to only read, as the driver takes it. */
export interface ReadPipeline {
  readonly stages: readonly Document[];
  /** The operators, in order, such as `$match`; never their bodies. */
  readonly operators: readonly string[];
}

/** Every stage of a pipeline's text, on or off, parsed in main whatever the renderer checked. */
export function parsedStages(text: string): ParsedStage[] {
  const parsed = parsePipeline(text);
  if (!parsed.ok) {
    const { line, column } = position(text, parsed.error.offset);
    throw new UserFacingError(
      'INVALID_QUERY',
      `The pipeline is not valid (line ${line}, column ${column}).`,
    );
  }
  return parsed.value.stages;
}

/** The enabled stages of a pipeline's text. */
export function pipelineStages(text: string): BsonDocument[] {
  return parsedStages(text)
    .filter((stage) => stage.enabled)
    .map((stage) => stage.document);
}

/** Driver documents for parsed stages. Messages name the stage, never its values. */
export function driverStages(stages: BsonDocument[]): Document[] {
  return stages.map((stage, index) => {
    try {
      return toDriverDocument(stage);
    } catch (error: unknown) {
      if (!(error instanceof QueryValueError)) throw error;
      throw new UserFacingError(
        'INVALID_QUERY',
        `Stage ${index + 1} holds a value the server cannot be sent (${error.valueType}).`,
      );
    }
  });
}

/** A pipeline's text as a read; refused when any stage writes. */
export function readPipeline(text: string): ReadPipeline {
  const stages = pipelineStages(text);
  for (const stage of stages) {
    const operator = stageOperator(stage);
    if (operator === '$changeStream') {
      throw new UserFacingError(
        'INVALID_QUERY',
        'A $changeStream pipeline never ends, so it cannot be previewed or run here.',
      );
    }
    if (mentionsWriteStage(stage)) {
      throw new UserFacingError(
        'INVALID_QUERY',
        'This pipeline writes ($out or $merge). Previews never write; run the whole pipeline to write, after confirming.',
      );
    }
  }
  return {
    stages: driverStages(stages),
    operators: stages.map((stage) => stageOperator(stage) ?? ''),
  };
}

/** The first key of a driver stage, whatever its form. */
function driverOperator(stage: Document): string | undefined {
  return stage instanceof Map
    ? (stage.keys().next().value as string | undefined)
    : Object.keys(stage)[0];
}

/**
 * Runs a read pipeline, with stages Burrowly adds (a `$limit`, say) around
 * it, on a collection or (`db.aggregate`) on the database itself. Every
 * stage is checked again here, so nothing that writes is sent even if a
 * caller built its list wrongly.
 */
export function aggregateRead(
  target: Collection | Db,
  stages: readonly Document[],
  options: AggregateOptions & { signal?: AbortSignal },
): AggregationCursor {
  for (const stage of stages) {
    const operator = driverOperator(stage);
    if (operator !== undefined && NOT_READS.has(operator)) {
      throw new UserFacingError('INVALID_QUERY', 'Reads never run $out, $merge or $changeStream.');
    }
  }
  return target.aggregate([...stages], options);
}
