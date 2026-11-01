// SPDX-License-Identifier: GPL-3.0-or-later

import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BSON } from 'mongodb';
import { pipelineCode } from '@burrowly/core';
import type { Logger } from '../logger';
import { exportPipelineCode, generatePipelineCode } from './code-export';
import { driverStages, parsedStages, pipelineStages } from './read-pipeline';

/** A stage of every type the Node.js driver writes. */
const PIPELINE = `[
  { $match: {
    s: "a\\"b\\n\\u2028",
    i: -2147483648,
    l: NumberLong("-9223372036854775808"),
    big: NumberLong("9007199254740993"),
    whole: Double(1),
    negativeZero: -0.0,
    huge: 1e21,
    d: 0.1,
    nan: NaN,
    inf: -Infinity,
    dec: NumberDecimal("1.10"),
    at: ISODate("2024-05-01T10:30:00.123Z"),
    old: new Date(-62167219200000),
    id: ObjectId("64b7f0f0f0f0f0f0f0f0f0f0"),
    uuid: UUID("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a"),
    bin: BinData(128, "AQL/"),
    short4: BinData(4, "AQI="),
    re: { $regularExpression: { pattern: "^a/b", options: "imsux" } },
    ts: Timestamp(4294967295, 1),
    min: MinKey(),
    max: MaxKey(),
    t: true,
    n: null,
    "b c": [1, "x", { y: [] }],
    __proto__: { p: 1 },
  } },
  // { $limit: 5 },
  { $addFields: { f: { $function: { body: Code("function (a) { return a; }"), args: ["$i"], lang: "js" } } } },
  { $project: { scoped: { $literal: { $code: "f(x)", $scope: { x: 1 } } } } },
]`;

/** Next to the app's node_modules, so the module imports the app's `mongodb`. */
const appRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');
let folder: string;

beforeAll(async () => {
  folder = await mkdtemp(join(appRoot, 'node_modules', '.burrowly-code-test-'));
});

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

const request = {
  database: 'shop',
  collection: 'orders',
  pipeline: PIPELINE,
  language: 'node',
} as const;

describe('Node.js code', () => {
  it('builds, with the driver, exactly the stages main sends', async () => {
    const result = pipelineCode('node', {
      database: 'shop',
      collection: 'orders',
      stages: parsedStages(PIPELINE),
    });
    if (!result.ok) throw new Error(result.unsupported);
    const file = join(folder, 'round-trip.mjs');
    await writeFile(
      file,
      [
        result.parts.imports,
        'import { BSON } from "mongodb";',
        result.parts.pipeline,
        'console.log(BSON.EJSON.stringify(pipeline, { relaxed: false }));',
      ].join('\n'),
    );
    const { stdout } = await promisify(execFile)(process.execPath, [file]);
    const expected = BSON.EJSON.stringify(driverStages(pipelineStages(PIPELINE)), {
      relaxed: false,
    });
    expect(JSON.parse(stdout)).toEqual(JSON.parse(expected));
    // Both stages that are on, and the field named __proto__ as a field.
    expect(JSON.parse(stdout)).toHaveLength(3);
    expect(stdout).toContain('"__proto__":{"p":{"$numberInt":"1"}}');
  });
});

describe('exportPipelineCode', () => {
  it('copies the code main writes, never code from the renderer', async () => {
    const writeClipboard = vi.fn(() => Promise.resolve());
    const chooseFile = vi.fn();
    const logger = makeLogger();
    await expect(
      exportPipelineCode(
        { ...request, destination: 'clipboard' },
        { writeClipboard, chooseFile, logger },
      ),
    ).resolves.toEqual({ written: true, path: null });
    expect(writeClipboard).toHaveBeenCalledWith(generatePipelineCode(request));
    expect(chooseFile).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('aggregate.code_exported', {
      language: 'node',
      destination: 'clipboard',
    });
  });

  it('saves to the file picked in main, leaving no partial file', async () => {
    const path = join(folder, 'Pipeline.java');
    const logger = makeLogger();
    await expect(
      exportPipelineCode(
        { ...request, language: 'java', destination: 'file' },
        { writeClipboard: vi.fn(), chooseFile: () => Promise.resolve(path), logger },
      ),
    ).resolves.toEqual({ written: true, path });
    expect(await readFile(path, 'utf8')).toBe(
      generatePipelineCode({ ...request, language: 'java' }),
    );
    expect((await readdir(folder)).filter((name) => name.endsWith('.partial'))).toEqual([]);
    // Neither the code nor the path is logged.
    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).not.toContain(folder);
    expect(logged).not.toContain('$match');
  });

  it('writes nothing when the Save dialog is closed', async () => {
    const writeClipboard = vi.fn();
    await expect(
      exportPipelineCode(
        { ...request, destination: 'file' },
        { writeClipboard, chooseFile: () => Promise.resolve(null), logger: makeLogger() },
      ),
    ).resolves.toEqual({ written: false, path: null });
    expect(writeClipboard).not.toHaveBeenCalled();
  });

  it('reports a file it cannot write by its error code, and cleans up', async () => {
    const path = join(folder, 'missing', 'pipeline.py');
    await expect(
      exportPipelineCode(
        { ...request, language: 'python', destination: 'file' },
        { writeClipboard: vi.fn(), chooseFile: () => Promise.resolve(path), logger: makeLogger() },
      ),
    ).rejects.toMatchObject({
      code: 'INTERNAL',
      message: 'The file could not be written (ENOENT).',
    });
  });

  it('refuses a pipeline that does not parse, or holds what the language cannot write, before asking for a file', async () => {
    const chooseFile = vi.fn();
    const deps = { writeClipboard: vi.fn(), chooseFile, logger: makeLogger() };
    await expect(
      exportPipelineCode({ ...request, pipeline: '[{ $match: ', destination: 'file' }, deps),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    await expect(
      exportPipelineCode(
        {
          ...request,
          pipeline: '[{ $match: { s: { $symbol: "secret" } } }]',
          destination: 'file',
        },
        deps,
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: 'This pipeline holds a Symbol, which JavaScript code cannot write.',
    });
    expect(chooseFile).not.toHaveBeenCalled();
  });
});
