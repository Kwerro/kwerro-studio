// SPDX-License-Identifier: GPL-3.0-or-later

import type { Document } from 'mongodb';
import { mentionsWriteStage, stageOperator, writeTarget } from '@burrowly/core';
import {
  CollectionNameSchema,
  DatabaseNameSchema,
  type PipelineWriteStage,
} from '@burrowly/shared';
import { driverStages, pipelineStages } from '../aggregate/read-pipeline';
import { UserFacingError } from '../ipc/user-facing-error';

/** A pipeline checked to write once, with its last stage, to a collection it names. */
export interface WritePipeline {
  /** Every stage, the write last, as the driver takes them. */
  readonly stages: readonly Document[];
  /** The stages before the write: what it would write, run as a read. */
  readonly before: readonly Document[];
  readonly operator: PipelineWriteStage;
  readonly target: { database: string; collection: string };
}

/**
 * Reads a pipeline that writes. Its `$out` or `$merge` must be its last
 * stage, at the top level, naming the target as text; nothing else in it
 * may write. Messages never quote the pipeline.
 */
export function writePipeline(text: string, database: string): WritePipeline {
  const stages = pipelineStages(text);
  const found = writeTarget(stages);
  if (!found) {
    throw new UserFacingError(
      'INVALID_QUERY',
      'This pipeline does not write ($out or $merge); run it as a read.',
    );
  }
  if (found.index !== stages.length - 1) {
    throw new UserFacingError('INVALID_QUERY', `${found.operator} must be the last stage.`);
  }
  const before = stages.slice(0, -1);
  for (const stage of before) {
    if (stageOperator(stage) === '$changeStream' || mentionsWriteStage(stage)) {
      throw new UserFacingError(
        'INVALID_QUERY',
        `Only the last stage may write, and a $changeStream never ends.`,
      );
    }
  }
  const targetDatabase = found.database ?? database;
  if (
    found.collection === undefined ||
    !CollectionNameSchema.safeParse(found.collection).success ||
    !DatabaseNameSchema.safeParse(targetDatabase).success
  ) {
    throw new UserFacingError(
      'INVALID_QUERY',
      `Name the collection ${found.operator} writes to as text, such as "summary" or { db: "reports", coll: "summary" }.`,
    );
  }
  const driver = driverStages(stages);
  return {
    stages: driver,
    before: driver.slice(0, -1),
    operator: found.operator,
    target: { database: targetDatabase, collection: found.collection },
  };
}
