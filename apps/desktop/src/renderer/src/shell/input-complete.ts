// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * Whether a shell input is complete, so Enter runs it, or still open, so
 * Enter starts a new line: an unclosed bracket, string, template literal or
 * block comment leaves it open. This reads tokens only, not grammar, so it
 * never decides that an input is wrong: one with a stray closing bracket
 * counts as complete, and running it shows the engine's own error.
 */

const CLOSERS: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** After these words an expression starts, so a `/` begins a regular expression. */
const BEFORE_EXPRESSION = new Set([
  'await',
  'case',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
]);

const isWordChar = (char: string): boolean => /[\w$]/.test(char);

/** The index just past a quoted string starting at `start`, or -1 if it does not close. */
function skipQuoted(text: string, start: number): number {
  const quote = text.charAt(start);
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === '\\') index += 1;
    else if (char === quote) return index + 1;
    // A line break ends the string with an error the engine reports.
    else if (char === '\n') return index;
  }
  return -1;
}

/** The index just past a regular expression starting at `start`, or -1 if it is not one. */
function skipRegex(text: string, start: number): number {
  let inClass = false;
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === '\n') return -1;
    if (char === '\\') index += 1;
    else if (char === '[') inClass = true;
    else if (char === ']') inClass = false;
    else if (char === '/' && !inClass) {
      let end = index + 1;
      while (end < text.length && isWordChar(text.charAt(end))) end += 1;
      return end;
    }
  }
  return -1;
}

export function isInputComplete(text: string): boolean {
  /** What closes each open construct: `)`, `]`, `}`, a template's backtick, or `${`'s `}`. */
  const open: string[] = [];
  let regexAllowed = true;
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    const next = text.charAt(index + 1);

    if (open.at(-1) === '`') {
      if (char === '\\') index += 2;
      else if (char === '`') {
        open.pop();
        index += 1;
        regexAllowed = false;
      } else if (char === '$' && next === '{') {
        open.push('${');
        index += 2;
        regexAllowed = true;
      } else index += 1;
      continue;
    }

    if (/\s/.test(char)) {
      index += 1;
    } else if (char === '/' && next === '/') {
      const end = text.indexOf('\n', index);
      index = end === -1 ? text.length : end;
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2);
      if (end === -1) return false;
      index = end + 2;
    } else if (char === '"' || char === "'") {
      const end = skipQuoted(text, index);
      if (end === -1) return false;
      index = end;
      regexAllowed = false;
    } else if (char === '`') {
      open.push('`');
      index += 1;
    } else if (char === '/' && regexAllowed && skipRegex(text, index) !== -1) {
      index = skipRegex(text, index);
      regexAllowed = false;
    } else if (CLOSERS[char]) {
      open.push(CLOSERS[char]);
      index += 1;
      regexAllowed = true;
    } else if (char === ')' || char === ']' || char === '}') {
      const top = open.at(-1);
      if (char === '}' && top === '${') open.pop();
      else if (top === char) open.pop();
      // A closer that matches nothing: the engine reports it.
      else return true;
      index += 1;
      regexAllowed = char === '}';
    } else if (isWordChar(char)) {
      let end = index + 1;
      while (end < text.length && isWordChar(text.charAt(end))) end += 1;
      regexAllowed = BEFORE_EXPRESSION.has(text.slice(index, end));
      index = end;
    } else {
      index += 1;
      regexAllowed = true;
    }
  }
  return open.length === 0;
}
