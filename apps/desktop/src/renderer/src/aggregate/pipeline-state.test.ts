// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  addStage,
  changeOperator,
  checkStage,
  emptyPipeline,
  exportablePipeline,
  moveStage,
  openPipeline,
  pipelineToSave,
  newStage,
  rawPreview,
  removeStage,
  runFirstPage,
  runNextPage,
  runPreviousPage,
  runnablePipeline,
  startRun,
  stageInputFields,
  stagePreviews,
  toBuilder,
  toRaw,
  updateStage,
  withRunPageSize,
  type BuilderStage,
  type TabPipeline,
} from './pipeline-state';

const stage = (operator: string, body: string, enabled = true): BuilderStage => ({
  ...newStage(operator),
  body,
  enabled,
});

const withStages = (...stages: BuilderStage[]): TabPipeline => ({ ...emptyPipeline, stages });
const operators = (pipeline: TabPipeline) => pipeline.stages.map((item) => item.operator);

describe('editing stages', () => {
  const a = stage('$match', '{ a: 1 }');
  const b = stage('$sort', '{ a: 1 }');
  const c = stage('$limit', '5');

  it('adds a stage after another, or first', () => {
    const added = newStage('$skip');
    expect(operators(addStage(withStages(a, b), 0, added))).toEqual(['$match', '$skip', '$sort']);
    expect(operators(addStage(withStages(a), -1, added))).toEqual(['$skip', '$match']);
    expect(operators(addStage(emptyPipeline, -1))).toEqual(['$match']);
  });

  it('removes and moves stages, leaving the ends alone', () => {
    const pipeline = withStages(a, b, c);
    expect(operators(removeStage(pipeline, b.id))).toEqual(['$match', '$limit']);
    expect(operators(moveStage(pipeline, c.id, -1))).toEqual(['$match', '$limit', '$sort']);
    expect(operators(moveStage(pipeline, a.id, 1))).toEqual(['$sort', '$match', '$limit']);
    expect(moveStage(pipeline, a.id, -1)).toBe(pipeline);
    expect(moveStage(pipeline, c.id, 1)).toBe(pipeline);
  });

  it('starts a new operator with its usual body unless the body was written', () => {
    const fresh = newStage('$match');
    const changed = changeOperator(withStages(fresh), fresh.id, '$limit');
    expect(changed.stages[0]).toMatchObject({ operator: '$limit', body: '10' });
    const written = updateStage(withStages(fresh), fresh.id, { body: '{ x: 1 }' });
    expect(changeOperator(written, fresh.id, '$set').stages[0]?.body).toBe('{ x: 1 }');
  });
});

describe('stagePreviews', () => {
  const previews = (...stages: BuilderStage[]) => stagePreviews(stages, stages.map(checkStage));

  it('previews each enabled stage with the enabled stages up to it', () => {
    const [first, second, third] = previews(
      stage('$match', '{ a: 1 }'),
      stage('$limit', '5', false),
      stage('$project', '{ a: 1 }'),
    );
    expect(first).toEqual({
      kind: 'run',
      pipeline: '[\n  { $match: { a: 1 } },\n]',
      writes: false,
    });
    expect(second).toEqual({ kind: 'off' });
    expect(third).toEqual({
      kind: 'run',
      pipeline: '[\n  { $match: { a: 1 } },\n  { $project: { a: 1 } },\n]',
      writes: false,
    });
  });

  it('does not preview a stage that does not parse, nor those after it', () => {
    expect(
      previews(stage('$match', '{ a: '), stage('$limit', '1'), stage('$skip', '1', false)).map(
        (preview) => preview.kind,
      ),
    ).toEqual(['invalid', 'blocked', 'off']);
    // A broken stage that is off does not block the others.
    expect(previews(stage('$match', '{', false), stage('$limit', '1'))[1]?.kind).toBe('run');
  });

  it('previews a stage that writes by its input, never the write itself', () => {
    const [, out] = previews(stage('$match', '{}'), stage('$out', '"copy"'));
    expect(out).toEqual({ kind: 'run', pipeline: '[\n  { $match: {} },\n]', writes: true });
    expect(previews(stage('$merge', '"copy"'))[0]).toEqual({
      kind: 'run',
      pipeline: '[]',
      writes: true,
    });
  });
});

describe('stageInputFields', () => {
  it("follows each stage's output, through stages that are off or broken", () => {
    const stages = [
      stage('$set', '{ total: 1 }'),
      stage('$unset', '"name"', false),
      stage('$match', '{ broken'),
      stage('$group', '{ _id: "$name", n: { $sum: 1 } }'),
      stage('$sort', '{ n: -1 }'),
    ];
    expect(stageInputFields(stages, stages.map(checkStage), ['_id', 'name'])).toEqual([
      ['_id', 'name'],
      ['_id', 'name', 'total'],
      ['_id', 'name', 'total'],
      ['_id', 'name', 'total'],
      ['_id', 'n'],
    ]);
  });

  it('is unknown after a stage whose output depends on the data', () => {
    const stages = [stage('$replaceWith', '{ $mergeObjects: ["$a"] }'), stage('$limit', '1')];
    expect(stageInputFields(stages, stages.map(checkStage), ['a'])).toEqual([['a'], undefined]);
  });
});

describe('switching between the builder and raw text', () => {
  const builder = withStages(stage('$match', '{ a: 1 }'), stage('$limit', '5', false));

  it('writes the stages out as raw text, those that are off commented out', () => {
    const raw = toRaw(builder);
    expect(raw.mode).toBe('raw');
    expect(raw.raw).toBe('[\n  { $match: { a: 1 } },\n  // { $limit: 5 },\n]');
  });

  it('keeps raw text as written while it reads as the same stages', () => {
    const written = '[\n  // first the filter\n  { $match: { a: 1 } }, // { $limit: 5 }\n]';
    const back = toBuilder({ ...builder, mode: 'raw', raw: written });
    if (!back.ok) throw new Error('expected the text to parse');
    expect(back.otherComments).toBe(1);
    expect(operators(back.pipeline)).toEqual(['$match', '$limit']);
    expect(back.pipeline.stages[1]?.enabled).toBe(false);
    expect(toRaw(back.pipeline).raw).toBe(written);
    // Once a stage changes, the text is written out again.
    const changed = updateStage(back.pipeline, back.pipeline.stages[0]?.id ?? '', { body: '{}' });
    expect(toRaw(changed).raw).toBe('[\n  { $match: {} },\n  // { $limit: 5 },\n]');
  });

  it('refuses to switch to the builder while the text does not parse', () => {
    const result = toBuilder({ ...builder, mode: 'raw', raw: '[ { $match: { a: } } ]' });
    expect(result).toMatchObject({ ok: false, error: { code: expect.any(String) as string } });
  });
});

describe('rawPreview', () => {
  it('previews the whole pipeline, or what its first write would write', () => {
    expect(rawPreview('[ { $match: {} }, // { $limit: 1 },\n { $skip: 1 } ]')).toEqual({
      kind: 'run',
      pipeline: '[\n  { $match: {} },\n  { $skip: 1 },\n]',
      writes: false,
    });
    expect(rawPreview('[ { $match: {} }, { $out: "copy" } ]')).toEqual({
      kind: 'run',
      pipeline: '[\n  { $match: {} },\n]',
      writes: true,
    });
    expect(rawPreview('[]')).toEqual({ kind: 'run', pipeline: '[]', writes: false });
    expect(rawPreview('[ { $match: ').kind).toBe('invalid');
  });
});

describe('running the whole pipeline', () => {
  it('runs the enabled stages, as text, unless one does not parse', () => {
    const builder = withStages(stage('$match', '{ a: 1 }'), stage('$limit', '5', false));
    expect(runnablePipeline(builder)).toEqual({
      ok: true,
      pipeline: '[\n  { $match: { a: 1 } },\n]',
      writes: false,
    });
    expect(runnablePipeline(withStages(stage('$match', '{ a: ')))).toEqual({
      ok: false,
      reason: 'invalid',
    });
    // A broken stage that is off does not stop the run.
    expect(runnablePipeline(withStages(stage('$match', '{', false))).ok).toBe(true);
    const raw = { ...emptyPipeline, mode: 'raw' as const, raw: '[ { $out: "copy" } ]' };
    expect(runnablePipeline(raw)).toMatchObject({ ok: true, writes: true });
    expect(runnablePipeline({ ...raw, raw: '[ {' })).toEqual({ ok: false, reason: 'invalid' });
  });

  it('pages through a run, and starts again on a new run or page size', () => {
    let pipeline = startRun(emptyPipeline, '[]');
    expect(pipeline.run).toEqual({
      pipeline: '[]',
      id: 1,
      skip: 0,
      previousSkips: [],
      record: '[]',
    });
    pipeline = runNextPage(runNextPage(pipeline, 50), 40);
    expect(pipeline.run).toMatchObject({ skip: 90, previousSkips: [0, 50] });
    expect(runPreviousPage(pipeline).run).toMatchObject({ skip: 50, previousSkips: [0] });
    expect(runFirstPage(pipeline).run).toMatchObject({ skip: 0, previousSkips: [] });
    expect(withRunPageSize(pipeline, 100)).toMatchObject({ pageSize: 100, run: { skip: 0 } });
    expect(startRun(pipeline, '[]').run).toMatchObject({ id: 2, skip: 0 });
    expect(runNextPage(emptyPipeline, 10)).toBe(emptyPipeline);
  });
});

describe('exporting to code', () => {
  it('keeps stages that are off, so the code can say they were left out', () => {
    const builder = withStages(stage('$match', '{ a: 1 }'), stage('$limit', '5', false));
    const exported = exportablePipeline(builder);
    expect(
      exported.ok && exported.stages.map(({ operator, enabled }) => [operator, enabled]),
    ).toEqual([
      ['$match', true],
      ['$limit', false],
    ]);
  });

  it('refuses a stage that is on and does not read on its own', () => {
    expect(exportablePipeline(withStages(stage('$match', '{ a: ')))).toEqual({ ok: false });
    // A body that would add a stage of its own.
    expect(exportablePipeline(withStages(stage('$match', '{} }, { $out: "x"')))).toEqual({
      ok: false,
    });
    expect(exportablePipeline(withStages(stage('$match', '{', false))).ok).toBe(true);
  });

  it('exports raw text as written', () => {
    const raw = { ...emptyPipeline, mode: 'raw' as const, raw: '[ { $limit: 1 } ] // the end' };
    expect(exportablePipeline(raw)).toMatchObject({ ok: true, text: raw.raw });
    expect(exportablePipeline({ ...raw, raw: '[ {' })).toEqual({ ok: false });
  });
});

describe('history and saved pipelines', () => {
  it('keeps with a run the pipeline as written, stages that are off and all', () => {
    const builder = withStages(stage('$match', '{ a: 1 }'), stage('$limit', '5', false));
    const run = runnablePipeline(builder);
    if (!run.ok) throw new Error('not runnable');
    expect(startRun(builder, run.pipeline).run?.record).toBe(
      '[\n  { $match: { a: 1 } },\n  // { $limit: 5 },\n]',
    );
    const raw = { ...emptyPipeline, mode: 'raw' as const, raw: '[ { $limit: 1 } ] // note' };
    expect(startRun(raw, '[]').run?.record).toBe(raw.raw);
  });

  it('has nothing to save while the pipeline is empty', () => {
    expect(pipelineToSave(emptyPipeline)).toBeNull();
    expect(pipelineToSave({ ...emptyPipeline, mode: 'raw', raw: ' [ ] ' })).toBeNull();
    expect(pipelineToSave(withStages(stage('$match', '{}')))).toBe('[\n  { $match: {} },\n]');
  });

  it('opens a pipeline in the builder when it reads as stages, otherwise as raw text', () => {
    const builder = startRun(withStages(stage('$match', '{}')), '[]');
    const opened = openPipeline(builder, '[\n  { $limit: 2 },\n  // { $skip: 1 },\n]');
    expect(opened.mode).toBe('builder');
    expect(opened.run).toBeNull();
    expect(opened.stages.map(({ operator, enabled }) => [operator, enabled])).toEqual([
      ['$limit', true],
      ['$skip', false],
    ]);
    const broken = openPipeline(builder, '[ { $limit: ');
    expect(broken).toMatchObject({ mode: 'raw', raw: '[ { $limit: ' });
    const raw = { ...emptyPipeline, mode: 'raw' as const };
    expect(openPipeline(raw, '[ { $limit: 2 } ]')).toMatchObject({
      mode: 'raw',
      raw: '[ { $limit: 2 } ]',
    });
  });
});
