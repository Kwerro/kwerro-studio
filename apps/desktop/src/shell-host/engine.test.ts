// SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { quickjsWasmPath } from '../../../../packages/shell/tooling/vite-plugin';
import type { ShellDisplay } from '@burrowly/shared/shell';
import { ShellEngine, type EvaluationReport } from './engine';

const wasm = readFileSync(quickjsWasmPath());

describe('ShellEngine', () => {
  let engine: ShellEngine;
  let stopFlag: Int32Array;
  let printed: string[];

  beforeEach(async () => {
    stopFlag = new Int32Array(new SharedArrayBuffer(4));
    printed = [];
    engine = await ShellEngine.create({ wasm, stopFlag, memoryLimitBytes: 64 * 1024 * 1024 });
  });

  const run = (code: string, timeLimitMs = 5_000): Promise<EvaluationReport> =>
    engine.evaluate(code, { timeLimitMs, onPrint: (text) => printed.push(text) });

  const shown = async (code: string): Promise<ShellDisplay | undefined> => {
    const { outcome } = await run(code);
    if (outcome.kind === 'none') return undefined;
    if (outcome.kind !== 'value')
      throw new Error(`Expected a value, got ${JSON.stringify(outcome)}`);
    return outcome.display;
  };

  /** Text as shown; Extended JSON for data, with Int32s and strings read back for brevity. */
  const value = async (code: string): Promise<string | undefined> => {
    const display = await shown(code);
    if (!display) return undefined;
    if (display.type === 'text') return display.text;
    const parsed: unknown = JSON.parse(display.ejson);
    if (typeof parsed === 'string') return parsed;
    const int = (parsed as { $numberInt?: string } | null)?.$numberInt;
    return int ?? display.ejson;
  };

  it('shows the value of the last expression', async () => {
    expect(await value('1 + 1')).toBe('2');
    expect(await value('"text"')).toBe('text');
    expect(await value('({ a: 1, b: [1, 2], "odd key": null })')).toBe(
      '{"a":{"$numberInt":"1"},"b":[{"$numberInt":"1"},{"$numberInt":"2"}],"odd key":null}',
    );
    expect(await value('undefined')).toBeUndefined();
    expect(await value('let x = 1')).toBeUndefined();
  });

  it('keeps variables, functions and classes from one input to the next', async () => {
    await run('let n = 40; const k = 2; var v = 1; function twice(a) { return a * 2 } class C {}');
    expect(await value('n + k + v')).toBe('43');
    expect(await value('twice(21)')).toBe('42');
    expect(await value('C')).toBe('[class C]');
    expect(await value('n = n + 1; n')).toBe('41');
  });

  it('runs loops and multi-line inputs', async () => {
    expect(
      await value('let total = 0;\nfor (let i = 0; i < 5; i++) {\n  total += i;\n}\ntotal'),
    ).toBe('10');
  });

  it('prints with print and printjson, in order', async () => {
    await run("print('a', 1, { b: 2 }); printjson([1, 'x']); print()");
    expect(printed).toEqual(['a 1 { b: 2 }', '[ 1, "x" ]', '']);
  });

  it('gives user code no Node.js, Electron or host access', async () => {
    expect(
      await value(
        '[typeof process, typeof require, typeof module, typeof fetch, typeof __burrowlyHost].join()',
      ),
    ).toBe('undefined,undefined,undefined,undefined,undefined');
    expect(await value("typeof this.constructor.constructor('return this')().process")).toBe(
      'undefined',
    );
  });

  it('reports errors with their position in the input', async () => {
    const { outcome } = await run('let a = 1;\nnull.foo');
    expect(outcome).toEqual({
      kind: 'error',
      error: {
        name: 'TypeError',
        message: "cannot read property 'foo' of null",
        line: 2,
        column: 5,
      },
    });
  });

  it('reports syntax errors without running anything', async () => {
    const { outcome } = await run("print('ran');\nlet = ;");
    expect(outcome).toMatchObject({ kind: 'error', error: { name: 'SyntaxError', line: 2 } });
    expect(printed).toEqual([]);
  });

  it('reports thrown values that are not errors', async () => {
    expect((await run('throw { code: 7 }')).outcome).toEqual({
      kind: 'error',
      error: { name: 'Uncaught', message: '{ code: 7 }' },
    });
    expect((await run('throw new RangeError("too big")')).outcome).toMatchObject({
      error: { name: 'RangeError', message: 'too big' },
    });
  });

  describe('top-level await', () => {
    it('awaits an expression and shows its value', async () => {
      expect(await value('await Promise.resolve(41) + 1;')).toBe('42');
    });

    it('runs statements with await as an async body, saying declarations stay local', async () => {
      const report = await run('const r = await Promise.resolve(5);\nprint(r * 2)');
      expect(report).toEqual({ outcome: { kind: 'none' }, notice: 'localDeclarations' });
      expect(printed).toEqual(['10']);
      expect(await value('typeof r')).toBe('undefined');
    });

    it('reports a rejected await with the position in the input', async () => {
      const { outcome } = await run('await Promise.reject(new Error("no"))');
      expect(outcome).toMatchObject({ kind: 'error', error: { name: 'Error', message: 'no' } });
    });

    it('shows the result of a promise the input returns', async () => {
      expect(await value('Promise.resolve(3)')).toBe('3');
      expect(await value('new Promise(() => {})')).toBe('Promise { <pending> }');
    });

    it('keeps the original syntax error when no wrapping helps', async () => {
      const { outcome } = await run('await (');
      expect(outcome).toMatchObject({ kind: 'error', error: { name: 'SyntaxError', line: 1 } });
    });
  });

  describe('values and output', () => {
    // Large results need the default memory limit.
    beforeEach(async () => {
      engine = await ShellEngine.create({ wasm, stopFlag });
    });

    it('sends data as canonical Extended JSON, with its shape', async () => {
      expect(
        await shown(
          '({ _id: ObjectId("64b7f0f0f0f0f0f0f0f0f0f0"), n: NumberLong("9007199254740993") })',
        ),
      ).toEqual({
        type: 'data',
        shape: 'document',
        ejson: '{"_id":{"$oid":"64b7f0f0f0f0f0f0f0f0f0f0"},"n":{"$numberLong":"9007199254740993"}}',
      });
      expect(await shown('[{ a: 1 }, { a: 2.5 }]')).toEqual({
        type: 'data',
        shape: 'documents',
        ejson: '[{"a":{"$numberInt":"1"}},{"a":{"$numberDouble":"2.5"}}]',
      });
      expect(await shown('[1, "two"]')).toEqual({
        type: 'data',
        shape: 'value',
        ejson: '[{"$numberInt":"1"},"two"]',
      });
      expect(await shown('ISODate("2026-11-03T10:00:00Z")')).toEqual({
        type: 'data',
        shape: 'value',
        ejson: `{"$date":{"$numberLong":"${Date.UTC(2026, 10, 3, 10)}"}}`,
      });
    });

    it('shows values that are not data as text', async () => {
      expect(await shown('new Map([["k", 1]])')).toEqual({ type: 'text', text: 'Map { k: 1 }' });
      expect(await shown('({ f() {} })')).toEqual({ type: 'text', text: '{ f: [Function: f] }' });
      expect(await shown('const loop = {}; loop.self = loop; loop')).toEqual({
        type: 'text',
        text: '{ self: [Circular] }',
      });
    });

    it('prints BSON values the way they are typed', async () => {
      await run(
        'print({ id: ObjectId("64b7f0f0f0f0f0f0f0f0f0f0"), at: ISODate("2026-11-03T00:00:00Z"), ' +
          'n: NumberInt(7), big: NumberLong("5"), d: NumberDecimal("1.10"), x: Double(1) })',
      );
      expect(printed).toEqual([
        '{\n' +
          '  id: ObjectId("64b7f0f0f0f0f0f0f0f0f0f0"),\n' +
          '  at: ISODate("2026-11-03T00:00:00.000Z"),\n' +
          '  n: NumberInt(7),\n' +
          '  big: NumberLong("5"),\n' +
          '  d: NumberDecimal("1.10"),\n' +
          '  x: Double(1.0)\n' +
          '}',
      ]);
    });

    it('makes new ObjectIds and UUIDs from random bytes', async () => {
      const ids = await value('[ObjectId(), ObjectId(), new ObjectId()].map(String)');
      const hex = JSON.parse(ids ?? '[]') as string[];
      expect(new Set(hex).size).toBe(3);
      for (const id of hex) expect(id).toMatch(/^[0-9a-f]{24}$/);
      expect(await value('ObjectId().getTimestamp() <= new Date()')).toBe('true');
      const uuid = await value('UUID().toString()');
      expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    });

    it('refuses helper arguments that would lose or invent data', async () => {
      for (const code of [
        'ObjectId("nothex")',
        'NumberInt(1.5)',
        'NumberLong(2 ** 60)',
        'NumberDecimal("1,5")',
        'ISODate("not a date")',
        'BinData(0, "***")',
        'UUID("1234")',
        'Timestamp(-1, 0)',
      ]) {
        expect((await run(code)).outcome, code).toMatchObject({ kind: 'error' });
      }
    });

    it('cuts a large list of documents at a document, saying how many it shows', async () => {
      const display = await shown(
        'Array.from({ length: 2000 }, (_, i) => ({ i, pad: "x".repeat(10000) }))',
      );
      expect(display).toMatchObject({
        type: 'data',
        shape: 'documents',
        cutShort: { total: 2000 },
      });
      const { shown: count = 0 } = (display as { cutShort?: { shown: number } }).cutShort ?? {};
      expect(count).toBeGreaterThan(1000);
      expect(count).toBeLessThan(2000);
      expect((JSON.parse((display as { ejson: string }).ejson) as unknown[]).length).toBe(count);
    });

    it('cuts a large value that is not a list of documents as text', async () => {
      const display = await shown('"x".repeat(17 * 1024 * 1024)');
      expect(display?.type).toBe('text');
      expect((display as { text: string }).text.endsWith('… (cut short)')).toBe(true);
    });
  });

  describe('limits', () => {
    it('stops busy code when the stop flag is set, keeping variables', async () => {
      // In one thread busy code blocks the test, so the engine's clock sets the flag
      // (the host thread does this in the app; see host.integration.test.ts).
      let ticks = 0;
      const flag = new Int32Array(new SharedArrayBuffer(4));
      const stoppable = await ShellEngine.create({
        wasm,
        stopFlag: flag,
        now: () => {
          ticks += 1;
          if (ticks > 20) Atomics.store(flag, 0, 1);
          return Date.now();
        },
      });
      const options = { timeLimitMs: 60_000, onPrint: () => undefined };
      await stoppable.evaluate('let kept = "yes"', options);
      ticks = 0;
      expect((await stoppable.evaluate('while (true) {}', options)).outcome).toEqual({
        kind: 'stopped',
        reason: 'stop',
        restarted: false,
      });
      ticks = Number.NEGATIVE_INFINITY;
      expect((await stoppable.evaluate('kept', options)).outcome).toEqual({
        kind: 'value',
        display: { type: 'data', shape: 'value', ejson: '"yes"' },
      });
    });

    it('stops busy code at the time limit', async () => {
      const started = Date.now();
      expect((await run('while (true) {}', 200)).outcome).toEqual({
        kind: 'stopped',
        reason: 'timeLimit',
        restarted: false,
      });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await value('1 + 1')).toBe('2');
    });

    it('stops a busy promise job at the time limit', async () => {
      expect((await run('Promise.resolve().then(() => { while (true) {} })', 200)).outcome).toEqual(
        { kind: 'stopped', reason: 'timeLimit', restarted: false },
      );
    });

    it('starts the shell again after running out of memory', async () => {
      await run('let before = 1');
      const { outcome } = await run('const big = []; while (true) big.push("x".repeat(100000))');
      expect(outcome).toEqual({ kind: 'stopped', reason: 'memory', restarted: true });
      expect(await value('typeof before')).toBe('undefined');
      expect(await value('1 + 1')).toBe('2');
    });

    it('turns runaway recursion into an error', async () => {
      const { outcome } = await run('function down(n) { return down(n + 1) + 1 }\ndown(0)');
      expect(outcome).toMatchObject({
        kind: 'error',
        error: { name: 'InternalError', message: 'stack overflow' },
      });
      expect(await value('1 + 1')).toBe('2');
    });
  });
});
