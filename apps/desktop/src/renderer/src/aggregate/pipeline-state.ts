// SPDX-License-Identifier: GPL-3.0-or-later

import {
  enabledPipelineText,
  parsePipeline,
  parseStageBody,
  pipelineText,
  stageOutputFields,
  WRITE_STAGES,
  type BsonDocument,
  type ParsedStage,
  type PipelineStage,
  type QuerySyntaxError,
} from '@burrowly/core';
import type { PipelineEditorMode } from '@burrowly/shared';

/** A stage of the builder: a stage of the pipeline, with an id that stays as it moves. */
export interface BuilderStage extends PipelineStage {
  id: string;
  /** Whether its preview is shown (and fetched). */
  previewOpen: boolean;
}

export { pipelineEditorModes, type PipelineEditorMode } from '@burrowly/shared';

/** The pipeline of a collection tab. */
export interface TabPipeline {
  mode: PipelineEditorMode;
  stages: BuilderStage[];
  /** The text raw mode edits; read into `stages` when switching to the builder. */
  raw: string;
  /** Previews read only the first documents of the collection. */
  sampleInput: boolean;
  /** The last run of the whole pipeline, whose results are shown; null before one. */
  run: PipelineRun | null;
  /** How many documents a page of a run shows. */
  pageSize: number;
}

/** A run of the whole pipeline, and the page of its output on show. */
export interface PipelineRun {
  /** The enabled stages as text, as they were when Run was pressed. */
  pipeline: string;
  /** Counts runs, so running the same pipeline again fetches fresh results. */
  id: number;
  /** Where the page shown starts. */
  skip: number;
  /** Where each earlier page started, so "previous" returns exactly there. */
  previousSkips: number[];
  /** The pipeline as written when Run was pressed, kept in history with the first page. */
  record: string;
}

export const emptyPipeline: TabPipeline = {
  mode: 'builder',
  stages: [],
  raw: '[]',
  sampleInput: false,
  run: null,
  pageSize: 50,
};

/** What a new stage of each kind starts with. */
const BODIES: Record<string, string> = {
  $match: '{  }',
  $group: '{ _id: null }',
  $limit: '10',
  $skip: '0',
  $count: '"count"',
  $unwind: '"$"',
  $sortByCount: '"$"',
  $unset: '""',
  $sample: '{ size: 10 }',
  $replaceRoot: '{ newRoot: "$" }',
  $replaceWith: '"$"',
  $lookup: '{ from: "", localField: "", foreignField: "", as: "" }',
  $out: '""',
};

export function newStage(operator = '$match'): BuilderStage {
  return {
    id: crypto.randomUUID(),
    operator,
    body: BODIES[operator] ?? '{  }',
    enabled: true,
    previewOpen: true,
  };
}

/** Adds a stage after the one at `index` (-1 adds it first). */
export function addStage(pipeline: TabPipeline, index: number, stage = newStage()): TabPipeline {
  const stages = [...pipeline.stages];
  stages.splice(index + 1, 0, stage);
  return { ...pipeline, stages };
}

export function removeStage(pipeline: TabPipeline, id: string): TabPipeline {
  return { ...pipeline, stages: pipeline.stages.filter((stage) => stage.id !== id) };
}

/** Moves a stage up (-1) or down (+1); unchanged at either end. */
export function moveStage(pipeline: TabPipeline, id: string, by: -1 | 1): TabPipeline {
  const from = pipeline.stages.findIndex((stage) => stage.id === id);
  const to = from + by;
  if (from === -1 || to < 0 || to >= pipeline.stages.length) return pipeline;
  const stages = [...pipeline.stages];
  const [moved] = stages.splice(from, 1);
  if (moved) stages.splice(to, 0, moved);
  return { ...pipeline, stages };
}

export function updateStage(
  pipeline: TabPipeline,
  id: string,
  update: Partial<Omit<BuilderStage, 'id'>>,
): TabPipeline {
  return {
    ...pipeline,
    stages: pipeline.stages.map((stage) => (stage.id === id ? { ...stage, ...update } : stage)),
  };
}

/**
 * Changes a stage's operator. A body still as the old operator started it
 * becomes what the new one starts with; one the user wrote is kept.
 */
export function changeOperator(pipeline: TabPipeline, id: string, operator: string): TabPipeline {
  const stage = pipeline.stages.find((item) => item.id === id);
  if (!stage) return pipeline;
  const untouched = stage.body === (BODIES[stage.operator] ?? '{  }');
  return updateStage(pipeline, id, {
    operator,
    ...(untouched && { body: BODIES[operator] ?? '{  }' }),
  });
}

/** A stage's body, read: its syntax error, or its document. */
export type StageCheck =
  { ok: true; document: BsonDocument } | { ok: false; error: QuerySyntaxError };

export function checkStage(stage: PipelineStage): StageCheck {
  const body = parseStageBody(stage.body);
  if (!body.ok) return body;
  return { ok: true, document: { type: 'document', fields: [[stage.operator, body.value]] } };
}

/** What a stage's preview shows. */
export type StagePreview =
  | { kind: 'off' }
  /** The stage's own body does not parse. */
  | { kind: 'invalid' }
  /** An enabled stage before it does not parse. */
  | { kind: 'blocked' }
  /**
   * The pipeline to run, as text: the enabled stages up to this one. A
   * stage that writes is previewed by what it would write: the stages
   * before it.
   */
  | { kind: 'run'; pipeline: string; writes: boolean };

export function stagePreviews(stages: PipelineStage[], checks: StageCheck[]): StagePreview[] {
  let blocked = false;
  return stages.map((stage, index): StagePreview => {
    if (!stage.enabled) return { kind: 'off' };
    const check = checks[index];
    if (!check?.ok) {
      blocked = true;
      return { kind: 'invalid' };
    }
    if (blocked) return { kind: 'blocked' };
    const writes = WRITE_STAGES.has(stage.operator);
    const upTo = stages.slice(0, writes ? index : index + 1);
    return { kind: 'run', pipeline: enabledPipelineText(upTo), writes };
  });
}

/**
 * The field paths the input of each stage has, as far as the stages tell:
 * the collection's for the first, then each stage's output. Undefined where
 * that depends on the data. Stages that are off or do not parse pass their
 * input on.
 */
export function stageInputFields(
  stages: PipelineStage[],
  checks: StageCheck[],
  collectionFields: string[],
): (string[] | undefined)[] {
  const inputs: (string[] | undefined)[] = [];
  let input: string[] | undefined = collectionFields;
  stages.forEach((stage, index) => {
    inputs.push(input);
    const check = checks[index];
    if (stage.enabled && check?.ok) input = stageOutputFields(check.document, input);
  });
  return inputs;
}

/**
 * Switches to raw mode. The raw text is the stages written out, unless it
 * already reads as them: then it stays as written, comments and all.
 */
export function toRaw(pipeline: TabPipeline): TabPipeline {
  if (pipeline.mode === 'raw') return pipeline;
  const text = pipelineText(pipeline.stages);
  const parsed = parsePipeline(pipeline.raw);
  const same = parsed.ok && pipelineText(parsed.value.stages) === text;
  return { ...pipeline, mode: 'raw', raw: same ? pipeline.raw : text };
}

export type ToBuilderResult =
  | { ok: true; pipeline: TabPipeline; otherComments: number }
  | { ok: false; error: QuerySyntaxError };

/**
 * Switches to the builder: the raw text read into stages, commented-out
 * stages as stages that are off. Refused while the text does not parse.
 * `otherComments` counts the comments the builder does not show.
 */
export function toBuilder(pipeline: TabPipeline): ToBuilderResult {
  if (pipeline.mode === 'builder') return { ok: true, pipeline, otherComments: 0 };
  const parsed = parsePipeline(pipeline.raw);
  if (!parsed.ok) return parsed;
  const stages = parsed.value.stages.map(({ operator, body, enabled }, index): BuilderStage => ({
    id: crypto.randomUUID(),
    operator,
    body,
    enabled,
    // A stage that is where it was keeps its preview shown or hidden.
    previewOpen: pipeline.stages[index]?.previewOpen ?? true,
  }));
  return {
    ok: true,
    pipeline: { ...pipeline, mode: 'builder', stages },
    otherComments: parsed.value.otherComments,
  };
}

/** What the preview of raw text shows: the whole pipeline, or what it would write. */
export type RawPreview =
  { kind: 'invalid'; error: QuerySyntaxError } | Extract<StagePreview, { kind: 'run' }>;

export function rawPreview(text: string): RawPreview {
  const parsed = parsePipeline(text);
  if (!parsed.ok) return { kind: 'invalid', error: parsed.error };
  const { stages } = parsed.value;
  const previews = stagePreviews(
    stages,
    stages.map(({ document }) => ({ ok: true, document })),
  );
  // The first stage that writes ends what is previewed; otherwise the last stage on.
  const writes = stages.findIndex((stage) => stage.enabled && WRITE_STAGES.has(stage.operator));
  const last = stages.findLastIndex((stage) => stage.enabled);
  const preview = previews[writes === -1 ? last : writes];
  return preview?.kind === 'run' ? preview : { kind: 'run', pipeline: '[]', writes: false };
}

/** What Run would run, or why it cannot. */
export type RunnablePipeline =
  | { ok: true; pipeline: string; writes: boolean }
  /** A stage that is on (or the raw text) does not parse. */
  | { ok: false; reason: 'invalid' };

export function runnablePipeline(pipeline: TabPipeline): RunnablePipeline {
  let stages: PipelineStage[];
  if (pipeline.mode === 'raw') {
    const parsed = parsePipeline(pipeline.raw);
    if (!parsed.ok) return { ok: false, reason: 'invalid' };
    stages = parsed.value.stages;
  } else {
    stages = pipeline.stages;
    if (stages.some((stage) => stage.enabled && !checkStage(stage).ok)) {
      return { ok: false, reason: 'invalid' };
    }
  }
  const writes = stages.some((stage) => stage.enabled && WRITE_STAGES.has(stage.operator));
  return { ok: true, pipeline: enabledPipelineText(stages), writes };
}

/** Starts a run of this pipeline text from its first page. */
export function startRun(pipeline: TabPipeline, text: string): TabPipeline {
  return {
    ...pipeline,
    run: {
      pipeline: text,
      id: (pipeline.run?.id ?? 0) + 1,
      skip: 0,
      previousSkips: [],
      record: pipelineSource(pipeline),
    },
  };
}

/** The pipeline as the user wrote it: the raw text, or the builder's stages written out. */
export function pipelineSource(pipeline: TabPipeline): string {
  return pipeline.mode === 'raw' ? pipeline.raw : pipelineText(pipeline.stages);
}

/** What Save would keep; null when there is nothing written yet. */
export function pipelineToSave(pipeline: TabPipeline): string | null {
  const text = pipelineSource(pipeline);
  return /^\s*\[\s*\]\s*$/.test(text) || text.trim() === '' ? null : text;
}

/**
 * Puts a pipeline from history or saved pipelines in the tab, without
 * running it: in the builder when the tab is in the builder and the text
 * reads as stages, otherwise as raw text. Results of an earlier run close.
 */
export function openPipeline(pipeline: TabPipeline, text: string): TabPipeline {
  const raw: TabPipeline = { ...pipeline, mode: 'raw', raw: text, run: null };
  if (pipeline.mode === 'raw') return raw;
  const built = toBuilder(raw);
  return built.ok ? built.pipeline : raw;
}

function withRun(pipeline: TabPipeline, change: (run: PipelineRun) => PipelineRun): TabPipeline {
  return pipeline.run ? { ...pipeline, run: change(pipeline.run) } : pipeline;
}

/** The page after the one shown, which held `shown` documents. */
export function runNextPage(pipeline: TabPipeline, shown: number): TabPipeline {
  return withRun(pipeline, (run) => ({
    ...run,
    skip: run.skip + shown,
    previousSkips: [...run.previousSkips, run.skip],
  }));
}

export function runPreviousPage(pipeline: TabPipeline): TabPipeline {
  return withRun(pipeline, (run) => ({
    ...run,
    skip: run.previousSkips.at(-1) ?? 0,
    previousSkips: run.previousSkips.slice(0, -1),
  }));
}

export function runFirstPage(pipeline: TabPipeline): TabPipeline {
  return withRun(pipeline, (run) => ({ ...run, skip: 0, previousSkips: [] }));
}

/** A new page size starts again from the first page. */
export function withRunPageSize(pipeline: TabPipeline, pageSize: number): TabPipeline {
  return runFirstPage({ ...pipeline, pageSize });
}

/**
 * The pipeline's text for export to code, stages that are off commented
 * out so the code can say they were left out. Invalid while a stage that
 * is on (or the raw text) does not parse.
 */
export function exportablePipeline(
  pipeline: TabPipeline,
): { ok: true; text: string; stages: ParsedStage[] } | { ok: false } {
  // As for Run: each stage that is on reads on its own, so no body adds stages.
  if (
    pipeline.mode === 'builder' &&
    pipeline.stages.some((stage) => stage.enabled && !checkStage(stage).ok)
  ) {
    return { ok: false };
  }
  const text = pipelineSource(pipeline);
  const parsed = parsePipeline(text);
  return parsed.ok ? { ok: true, text, stages: parsed.value.stages } : { ok: false };
}
