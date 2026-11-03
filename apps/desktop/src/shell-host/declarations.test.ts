// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { topLevelDeclarations } from './declarations';

describe('topLevelDeclarations', () => {
  it('finds names declared at the top level', () => {
    expect(
      topLevelDeclarations(
        'let a = 1; const b = 2\nvar c; function d() {} function* e() {} class F {}',
      ),
    ).toEqual(['a', 'b', 'c', 'd', 'e', 'F']);
  });

  it('leaves out names inside brackets, strings and comments', () => {
    expect(
      topLevelDeclarations(
        [
          'function outer() { let inner = 1 }',
          'if (x) { const hidden = 2 }',
          'const s = "let notMe = 1"; // let notThis',
          '/* const nor = this */ const t = `const nope = ${1}`',
          'db.let = 1; x.const',
        ].join('\n'),
      ),
    ).toEqual(['outer', 's', 't']);
  });

  it('skips destructuring, which it does not follow', () => {
    expect(topLevelDeclarations('const { a, b } = c; let [d] = e; let f = 1')).toEqual(['f']);
  });
});
