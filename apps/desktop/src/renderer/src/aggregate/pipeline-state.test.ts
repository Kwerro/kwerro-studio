// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  addStage,
  changeOperator,
  checkStage,
  emptyPipeline,
  moveStage,
  newStage,
  removeStage,
  stageInputFields,
  stagePreviews,
  updateStage,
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
