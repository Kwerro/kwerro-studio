// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * The names an input declares at its top level (`let`, `const`, `var`,
 * `function`, `class`), for the editor's completion. Top-level `let`,
 * `const` and `class` are not properties of the global object, so the
 * engine cannot list them; it keeps what each input declared instead.
 *
 * A scan, not a parse: strings, template literals and comments are skipped,
 * and only names outside every bracket count. Destructured names are left
 * out. It runs on inputs that compiled.
 */

const IDENTIFIER = /[A-Za-z_$][\w$]*/y;
const KEYWORDS = new Set(['let', 'const', 'var', 'function', 'class']);

export function topLevelDeclarations(code: string): string[] {
  const names: string[] = [];
  let depth = 0;
  let index = 0;
  /** The keyword just read at depth 0, waiting for its name. */
  let declaring = false;
  const word = (at: number): string | undefined => {
    IDENTIFIER.lastIndex = at;
    return IDENTIFIER.exec(code)?.[0];
  };
  while (index < code.length) {
    const char = code[index] ?? '';
    const next = code[index + 1];
    if (char === '/' && next === '/') {
      const end = code.indexOf('\n', index);
      index = end < 0 ? code.length : end;
      continue;
    }
    if (char === '/' && next === '*') {
      const end = code.indexOf('*/', index + 2);
      index = end < 0 ? code.length : end + 2;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      index += 1;
      while (index < code.length && code[index] !== char) {
        index += code[index] === '\\' ? 2 : 1;
      }
      index += 1;
      declaring = false;
      continue;
    }
    if ('([{'.includes(char)) {
      depth += 1;
      declaring = false;
    } else if (')]}'.includes(char)) {
      depth = Math.max(0, depth - 1);
    } else if (char === '*' && declaring) {
      // `function* name`
    } else if (/[A-Za-z_$]/.test(char)) {
      const found = word(index) ?? char;
      const before = index === 0 ? '' : (code[index - 1] ?? '');
      if (depth === 0 && !/[\w$.]/.test(before)) {
        if (declaring && !KEYWORDS.has(found)) names.push(found);
        declaring = KEYWORDS.has(found) && !declaring;
      } else {
        declaring = false;
      }
      index += found.length;
      continue;
    } else if (!/\s/.test(char)) {
      declaring = false;
    }
    index += 1;
  }
  return [...new Set(names)];
}
