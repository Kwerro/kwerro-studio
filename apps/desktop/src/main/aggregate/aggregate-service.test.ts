// SPDX-License-Identifier: GPL-3.0-or-later

import type { Collection } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { PIPELINE_PREVIEW_SIZE, PIPELINE_SAMPLE_INPUT } from '@burrowly/shared';
import { previewStages, toPipelineError } from './aggregate-service';
import { aggregateRead, readPipeline } from './read-pipeline';

describe('previewStages', () => {
  it('adds a limit one past what a preview shows', () => {
    expect(previewStages(readPipeline('[ { $match: { a: 1 } } ]'), false)).toEqual([
      { $match: { a: expect.anything() as unknown } },
      { $limit: PIPELINE_PREVIEW_SIZE + 1 },
    ]);
  });

  it('reads only the first documents, after a stage that must come first', () => {
    const sampled = previewStages(readPipeline('[ { $match: {} } ]'), true);
    expect(sampled[0]).toEqual({ $limit: PIPELINE_SAMPLE_INPUT });
    const geo = previewStages(
      readPipeline('[ { $geoNear: { near: [0, 0], distanceField: "d" } } ]'),
      true,
    );
    expect(Object.keys(geo[0] ?? {})).toEqual(['$geoNear']);
    expect(geo[1]).toEqual({ $limit: PIPELINE_SAMPLE_INPUT });
  });
});

describe('readPipeline', () => {
  it('reads enabled stages and their operators', () => {
    const pipeline = readPipeline('[ { $match: {} },\n  // { $skip: 1 },\n  { $limit: 2 } ]');
    expect(pipeline.operators).toEqual(['$match', '$limit']);
    expect(pipeline.stages).toHaveLength(2);
  });

  it('refuses pipelines that write or never end, and text that does not parse', () => {
    for (const text of [
      '[ { $out: "x" } ]',
      '[ { $merge: "x" } ]',
      '[ { $facet: { a: [ { $out: "x" } ] } } ]',
      '[ { $changeStream: {} } ]',
      '[ { $match: ',
    ]) {
      expect(() => readPipeline(text)).toThrow(expect.objectContaining({ code: 'INVALID_QUERY' }));
    }
  });
});

describe('aggregateRead', () => {
  it('refuses write stages added by a caller, without calling the driver', () => {
    const aggregate = vi.fn();
    const target = { aggregate } as unknown as Collection;
    for (const stage of [{ $out: 'x' }, { $merge: 'x' }, new Map([['$out', 'x']])]) {
      expect(() => aggregateRead(target, [{ $match: {} }, stage], {})).toThrow(
        expect.objectContaining({ code: 'INVALID_QUERY' }),
      );
    }
    expect(aggregate).not.toHaveBeenCalled();
    aggregateRead(target, [{ $match: {} }], {});
    expect(aggregate).toHaveBeenCalledOnce();
  });
});

describe('toPipelineError', () => {
  it('explains a preview that needs disk', () => {
    expect(toPipelineError({ code: 292 })).toMatchObject({ code: 'INVALID_QUERY' });
  });

  it("shows the server's refusal and maps other failures as reads do", () => {
    expect(
      toPipelineError({
        code: 40324,
        codeName: 'Location40324',
        errmsg: 'Unrecognized pipeline stage name: $x',
      }),
    ).toMatchObject({
      code: 'INVALID_QUERY',
      message: expect.stringContaining('$x') as string,
    });
    expect(toPipelineError({ code: 50 })).toMatchObject({ code: 'TIMEOUT' });
  });
});
