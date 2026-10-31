// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * What autocomplete should offer at a cursor in query text: a field name,
 * an operator, a value, a method of the chain, or a new query. The text
 * before the cursor is scanned for brackets, keys and strings; it need not
 * be valid (it rarely is while typing).
 */

export type QueryPart = 'filter' | 'projection' | 'sort';

/** Methods that may follow `find(…)` in a script. */
export const chainMethods = ['sort', 'projection', 'skip', 'limit'] as const;

/** Where the cursor is, and the text to replace from `from` to the cursor. */
export type CompletionSpot =
  | {
      at: 'key';
      part: QueryPart;
      /** In a script: the collection the query at the cursor names, if it names one. */
      collection?: string;
      /** Field names (`top`), operators on a field, or fields of array elements. */
      scope: 'top' | 'operators' | 'elemMatch';
      /** The field the operators or `$elemMatch` apply to. */
      field?: string;
      quoted: boolean;
      prefix: string;
      from: number;
    }
  | {
      at: 'value';
      part: QueryPart;
      /** In a script: the collection the query at the cursor names, if it names one. */
      collection?: string;
      /** The key whose value this is, e.g. a field name or `$type`. */
      key?: string;
      /** The field the value is compared with. */
      field?: string;
      quoted: boolean;
      prefix: string;
      from: number;
    }
  | { at: 'method'; methods: string[]; prefix: string; from: number }
  | { at: 'collection'; prefix: string; from: number }
  | { at: 'statement'; prefix: string; from: number }
  | { at: 'none' };

interface Frame {
  bracket: '{' | '[' | '(';
  part?: QueryPart | undefined;
  /** In a document: whether a key or a value comes next, and the current key. */
  expect: 'key' | 'value';
  key?: string | undefined;
  /** The key whose value this document or array is. */
  owner?: string | undefined;
  /** The field that operators inside apply to. */
  field?: string | undefined;
  /** For a call: its name. */
  call?: string | undefined;
  arg: number;
}

const LOGICAL = new Set(['$and', '$or', '$nor']);
const isOperator = (key: string | undefined): boolean => key?.startsWith('$') ?? false;
const TOKEN = /[\w$]/;

function callPart(call: string | undefined, arg: number): QueryPart | undefined {
  if (call === 'find') return arg === 0 ? 'filter' : 'projection';
  if (call === 'sort') return 'sort';
  if (call === 'projection') return 'projection';
  return undefined;
}

/**
 * The completion spot at `offset` in the text of a filter, projection or
 * sort, or of a script (`kind: 'script'`).
 */
export function completionSpot(
  text: string,
  offset: number,
  kind: QueryPart | 'script',
): CompletionSpot {
  const stack: Frame[] = [];
  let lastToken: string | undefined;
  /** The last character outside strings and comments that was not a space. */
  let previous = '';
  /** A `.` just followed a closing parenthesis at the top of a script. */
  let methodDot = false;
  let used = new Set<string>();
  /** The collection the current query of a script names (`db.x`, `db.getCollection("x")`, `db["x"]`). */
  let collection: string | undefined;

  const top = (): Frame | undefined => stack[stack.length - 1];

  const spotIn = (frame: Frame | undefined, prefix: string, from: number, quoted: boolean) => {
    if (!frame) {
      if (kind !== 'script' || quoted) return { at: 'none' } as const;
      return topLevel(prefix, from);
    }
    const part = frame.part;
    if (!part) return { at: 'none' } as const;
    if (frame.bracket === '{' && frame.expect === 'key') {
      const owner = frame.owner;
      const scope =
        owner === undefined || LOGICAL.has(owner)
          ? 'top'
          : owner === '$elemMatch'
            ? 'elemMatch'
            : 'operators';
      return {
        at: 'key',
        part,
        scope,
        ...(frame.field !== undefined && scope !== 'top' && { field: frame.field }),
        ...(collection !== undefined && { collection }),
        quoted,
        prefix,
        from,
      } as const;
    }
    if (frame.bracket === '(') return { at: 'none' } as const;
    const key = frame.bracket === '{' ? frame.key : frame.owner;
    const field = key !== undefined && !isOperator(key) ? key : frame.field;
    return {
      at: 'value',
      part,
      ...(key !== undefined && { key }),
      ...(field !== undefined && { field }),
      ...(collection !== undefined && { collection }),
      quoted,
      prefix,
      from,
    } as const;
  };

  const topLevel = (prefix: string, from: number): CompletionSpot => {
    if (methodDot) {
      // After db.getCollection("…") comes find; after find(…), the chain's methods.
      const methods = used.has('find')
        ? chainMethods.filter((method) => !used.has(method))
        : ['find'];
      return { at: 'method', methods, prefix, from };
    }
    if (prefix.startsWith('db.')) {
      const segments = prefix.split('.');
      if (segments.length === 2)
        return { at: 'collection', prefix: segments[1] ?? '', from: from + 3 };
      const last = segments[segments.length - 1] ?? '';
      return {
        at: 'method',
        methods: ['find'],
        prefix: last,
        from: from + prefix.length - last.length,
      };
    }
    if (previous === '' || previous === ';' || previous === ')') {
      return { at: 'statement', prefix, from };
    }
    return { at: 'none' };
  };

  const push = (bracket: Frame['bracket']) => {
    const parent = top();
    const frame: Frame = { bracket, expect: 'key', arg: 0 };
    if (bracket === '(') {
      frame.call = lastToken?.split('.').pop();
      frame.part = parent?.part;
      if (!parent && kind === 'script' && frame.call) {
        if (frame.call === 'find') used = new Set(['find']);
        else used.add(frame.call);
      }
    } else if (!parent) {
      frame.part = kind === 'script' ? undefined : kind;
    } else if (parent.bracket === '(') {
      frame.part = callPart(parent.call, parent.arg);
    } else if (parent.bracket === '{') {
      frame.part = parent.part;
      frame.owner = parent.key;
      frame.field =
        parent.key === undefined || LOGICAL.has(parent.key)
          ? undefined
          : isOperator(parent.key)
            ? parent.field
            : parent.key;
    } else {
      frame.part = parent.part;
      frame.owner = parent.owner;
      frame.field = parent.field;
    }
    stack.push(frame);
  };

  let i = 0;
  while (i < offset) {
    const char = text.charAt(i);
    if (/\s/.test(char)) {
      i += 1;
      continue;
    }
    if (char === '/' && text.charAt(i + 1) === '/') {
      const end = text.indexOf('\n', i);
      if (end === -1 || end >= offset) return { at: 'none' };
      i = end + 1;
      continue;
    }
    if (char === '/' && text.charAt(i + 1) === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1 || end + 2 > offset) return { at: 'none' };
      i = end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      let j = i + 1;
      while (j < text.length && text.charAt(j) !== char && text.charAt(j) !== '\n') {
        j += text.charAt(j) === '\\' ? 2 : 1;
      }
      if (j >= offset) return spotIn(top(), text.slice(i + 1, offset), i + 1, true);
      const content = text.slice(i + 1, j);
      const frame = top();
      if (
        stack.length === 1 &&
        ((frame?.bracket === '(' && frame.call === 'getCollection') || frame?.bracket === '[')
      ) {
        collection = content;
      }
      if (frame?.bracket === '{' && frame.expect === 'key') frame.key = content;
      lastToken = undefined;
      previous = char;
      i = j + 1;
      continue;
    }
    if (char === '/' && previous !== ')' && top()?.expect === 'value') {
      // A regex literal: skip it, flags and all.
      let j = i + 1;
      let inClass = false;
      while (j < text.length && text.charAt(j) !== '\n') {
        const c = text.charAt(j);
        if (c === '\\') j += 1;
        else if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
        j += 1;
      }
      if (j >= offset) return { at: 'none' };
      i = j + 1;
      while (i < text.length && TOKEN.test(text.charAt(i))) i += 1;
      previous = '/';
      continue;
    }
    if (char === '.' && stack.length === 0 && (previous === ')' || previous === ']')) {
      methodDot = true;
      previous = '.';
      i += 1;
      continue;
    }
    if (TOKEN.test(char) || (char === '-' && /\d/.test(text.charAt(i + 1)))) {
      let j = i + 1;
      while (j < text.length && (TOKEN.test(text.charAt(j)) || text.charAt(j) === '.')) j += 1;
      if (j >= offset) return spotIn(top(), text.slice(i, offset), i, false);
      const token = text.slice(i, j);
      const frame = top();
      if (frame?.bracket === '{' && frame.expect === 'key') frame.key = token;
      // A name right after a dot continues the chain; otherwise db or find starts a query.
      const continues = previous === '.';
      if (
        stack.length === 0 &&
        !continues &&
        (token === 'find' || token === 'db' || token.startsWith('db.'))
      ) {
        methodDot = false;
        // db.a.b.find: everything between db and the method names the collection.
        const segments = token.split('.');
        collection = segments.length > 2 ? segments.slice(1, -1).join('.') : undefined;
      }
      if (methodDot && stack.length === 0) methodDot = false;
      lastToken = token;
      previous = token.charAt(token.length - 1);
      i = j;
      continue;
    }
    const frame = top();
    switch (char) {
      case ':':
        if (frame?.bracket === '{') frame.expect = 'value';
        break;
      case ',':
        if (frame?.bracket === '{') {
          frame.expect = 'key';
          frame.key = undefined;
        } else if (frame) {
          frame.arg += 1;
        }
        break;
      case '{':
      case '[':
      case '(':
        push(char);
        break;
      case '}':
      case ']':
      case ')':
        stack.pop();
        break;
      case ';':
        methodDot = false;
        used = new Set();
        break;
    }
    if (char !== '(') lastToken = undefined;
    previous = char;
    i += 1;
  }
  return spotIn(top(), '', offset, false);
}
