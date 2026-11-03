// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { isInputComplete } from './input-complete';

describe('isInputComplete', () => {
  it('is complete with every bracket, string and comment closed', () => {
    for (const text of [
      '',
      '1 + 1',
      'db.orders.find({ status: "A" })',
      'function f() {\n  return [1, 2];\n}',
      "print('(')",
      'print("}")',
      'x = `a ${ { b: 1 }.b } c`',
      '// a comment with (',
      '/* a (comment) */ 1',
      'const re = /[(]/; re.test("(")',
      'if (x) { y } else { z }',
      'return /}/',
      'a / b / c',
    ]) {
      expect(isInputComplete(text), text).toBe(true);
    }
  });

  it('is open with a bracket, string, template or block comment left open', () => {
    for (const text of [
      'db.orders.find({',
      'function f() {\n  return 1;',
      '[1, 2,',
      '"unclosed',
      "print('also",
      'x = `a ${ b',
      'x = `line one\nline two',
      '/* still a comment',
      'f(/[)]/',
    ]) {
      expect(isInputComplete(text), text).toBe(false);
    }
  });

  it('leaves errors to the engine: a stray closer or a string cut by a line break runs', () => {
    expect(isInputComplete('f())')).toBe(true);
    expect(isInputComplete('"one\nline"')).toBe(false);
    expect(isInputComplete('"one\n')).toBe(true);
  });
});
