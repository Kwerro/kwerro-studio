// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * What autocomplete should offer at a cursor in query text: a field name,
 * an operator, a value, a method of the chain, or a new query. The text
 * before the cursor is scanned for brackets, keys and strings; it need not
 * be valid (it rarely is while typing).
 */

import {
  BULK_OPERATIONS,
  CHAIN_METHODS,
  isChainMethod,
  methodsOf,
  operationNamed,
  operationSpec,
  READ_CONCERNS,
  SCRIPT_OPERATIONS,
  VERBOSITIES,
  type ArgumentSpec,
  type ChainMethod,
  type OptionsSpec,
  type ScriptOperation,
  type ValueKind,
} from './script-methods';

export type QueryPart = 'filter' | 'projection' | 'sort' | 'update';

/** Where a method is offered: on a collection, after `explain(…)`, or later in a chain. */
export type MethodScope = 'collection' | 'explain' | 'chain';

/** A value offered for an option or argument with fixed values; `string` ones are quoted. */
export interface Choice {
  value: string;
  string: boolean;
}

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
  /** A method of a collection, after `explain(…)`, or of the chain so far. */
  | { at: 'method'; scope: MethodScope; methods: string[]; prefix: string; from: number }
  /** After `db.`: a collection, or a method of the database. */
  | { at: 'collection'; methods: string[]; prefix: string; from: number }
  | { at: 'statement'; prefix: string; from: number }
  /** A key of a method's options document. */
  | {
      at: 'option';
      options: { name: string; kind: ValueKind }[];
      quoted: boolean;
      prefix: string;
      from: number;
    }
  /** A value with fixed choices: a read preference, a verbosity, true or false. */
  | { at: 'choice'; choices: Choice[]; quoted: boolean; prefix: string; from: number }
  /** A field name written as text, as `distinct` takes. */
  | { at: 'fieldName'; collection?: string; quoted: boolean; prefix: string; from: number }
  /** Inside a pipeline argument, which starts at `start`: complete it as a pipeline. */
  | { at: 'pipeline'; start: number; collection?: string }
  | { at: 'none' };

/** The script method whose argument list holds the cursor, and which argument. */
export interface ScriptCall {
  method: { scope: 'operation'; name: ScriptOperation } | { scope: 'chain'; name: ChainMethod };
  signature: string;
  /** Where each parameter sits in the signature, as [start, end). */
  parameters: [number, number][];
  /** The argument the cursor is in, from 0. */
  argument: number;
}

/** What is at the top of a script statement so far. */
type Head =
  | { at: 'db' }
  /** `db.x`, `db.getCollection("x")`, `db["x"]`, or nothing before a bare `find(…)`. */
  | { at: 'collection' }
  /** `db.x.explain(…)`: an explainable method comes next. */
  | { at: 'explain' }
  /** A call of the operation, and the chain's methods so far. */
  | { at: 'call'; operation: ScriptOperation | undefined; used: Set<string>; done: boolean }
  | { at: 'other' };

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
  /** For a script method's call: its arguments, and what it is. */
  args?: readonly ArgumentSpec[] | undefined;
  method?: ScriptCall['method'] | undefined;
  /** For an options document: the options it may hold, and the keys written so far. */
  options?: OptionsSpec | undefined;
  keys?: string[] | undefined;
  /** For a pipeline argument: where its `[` is. */
  pipeline?: number | undefined;
  /** A bulkWrite's list of operations, or one operation (`{ updateOne: … }`) in it. */
  bulk?: 'list' | 'operation' | undefined;
}

const LOGICAL = new Set(['$and', '$or', '$nor']);
const isOperator = (key: string | undefined): boolean => key?.startsWith('$') ?? false;
const TOKEN = /[\w$]/;

/** Which part of a query an option's document is: a projection, or a sort-like key pattern. */
function optionPart(name: string | undefined, kind: ValueKind | undefined): QueryPart | undefined {
  if (name === 'projection' || name === 'fields') return 'projection';
  if (kind === 'sort' || kind === 'hint') return 'sort';
  if (kind === 'update' || kind === 'updateOrReplacement') return 'update';
  if (
    name === 'filter' ||
    name === 'query' ||
    name === 'partialFilterExpression' ||
    name === 'validator'
  ) {
    return 'filter';
  }
  return undefined;
}

/** The operations a bulkWrite's list may hold, as an options document's keys. */
const BULK_OPERATION_NAMES: OptionsSpec = Object.fromEntries(
  Object.keys(BULK_OPERATIONS).map((name) => [name, 'document']),
);

/** Fixed values a value of this kind may take. */
function choicesOf(kind: ValueKind | undefined): Choice[] {
  const strings = (values: readonly string[]) => values.map((value) => ({ value, string: true }));
  if (kind === undefined) return [];
  if (kind === 'boolean' || kind === 'documentOrBoolean') {
    return [
      { value: 'true', string: false },
      { value: 'false', string: false },
    ];
  }
  if (kind === 'verbosity') return strings(VERBOSITIES);
  if (kind === 'readConcern') return strings(READ_CONCERNS);
  if (typeof kind === 'object') return strings(kind.oneOf);
  return [];
}

/** A spot found in part of a text, moved to where that part starts in the whole. */
export function shiftSpot<T extends { at: string }>(spot: T, by: number): T {
  if ('from' in spot && typeof spot.from === 'number') return { ...spot, from: spot.from + by };
  if ('start' in spot && typeof spot.start === 'number') return { ...spot, start: spot.start + by };
  return spot;
}

/** A signature's parameters, as offsets in it: `find(filter?, projection?)` has two. */
export function signatureParameters(signature: string): [number, number][] {
  const open = signature.indexOf('(');
  const close = signature.lastIndexOf(')');
  if (open === -1 || close <= open + 1) return [];
  const parameters: [number, number][] = [];
  let start = open + 1;
  for (let i = start; i <= close; i += 1) {
    if (i === close || signature.charAt(i) === ',') {
      let from = start;
      while (signature.charAt(from) === ' ') from += 1;
      parameters.push([from, i]);
      start = i + 1;
    }
  }
  return parameters;
}

const DATABASE_METHODS = methodsOf('database');
const COLLECTION_METHODS = [...methodsOf('collection'), 'explain'];
const EXPLAINABLE = methodsOf('collection').filter(
  (method) => operationSpec(operationNamed('collection', method) ?? 'find').explainable,
);

/** The head after a name that is not called, such as `users` in `db.users`. */
function property(head: Head): Head {
  return head.at === 'db' || head.at === 'collection' ? { at: 'collection' } : { at: 'other' };
}

/** The head after a call of `name`, and what the call is. */
function called(
  head: Head,
  name: string,
): { head: Head; args?: readonly ArgumentSpec[]; method?: ScriptCall['method'] } {
  const operationCall = (operation: ScriptOperation | undefined, used: string[] = []) => ({
    head: { at: 'call', operation, used: new Set(used), done: false } as const,
    ...(operation && {
      args: SCRIPT_OPERATIONS[operation].args,
      method: { scope: 'operation', name: operation } as const,
    }),
  });
  switch (head.at) {
    case 'db':
      if (name === 'getCollection') return { head: { at: 'collection' } };
      return operationCall(operationNamed('database', name));
    case 'collection':
      if (name === 'explain') {
        return {
          head: { at: 'explain' },
          args: CHAIN_METHODS.explain.args,
          method: { scope: 'chain', name: 'explain' },
        };
      }
      return operationCall(operationNamed('collection', name));
    case 'explain': {
      const operation = operationNamed('collection', name);
      return operationCall(
        operation && operationSpec(operation).explainable ? operation : undefined,
        ['explain'],
      );
    }
    case 'call': {
      const chain = head.operation ? operationSpec(head.operation).chain : undefined;
      if (head.done || !isChainMethod(name) || !chain?.includes(name)) {
        return { head: { at: 'other' } };
      }
      const spec = CHAIN_METHODS[name];
      return {
        head: {
          ...head,
          used: new Set([...head.used, name]),
          done: spec.role === 'ending' || spec.role === 'explain',
        },
        args: spec.args,
        method: { scope: 'chain', name },
      };
    }
    case 'other':
      return { head };
  }
}

/** The methods offered after a dot, for what the statement is so far. */
function methodSpot(head: Head, prefix: string, from: number): CompletionSpot {
  switch (head.at) {
    case 'db':
      return { at: 'collection', methods: DATABASE_METHODS, prefix, from };
    case 'collection':
      return { at: 'method', scope: 'collection', methods: COLLECTION_METHODS, prefix, from };
    case 'explain':
      return { at: 'method', scope: 'explain', methods: EXPLAINABLE, prefix, from };
    case 'call': {
      const chain = head.operation ? operationSpec(head.operation).chain : undefined;
      if (head.done || !chain) return { at: 'none' };
      const methods = chain.filter((method) => !head.used.has(method));
      return { at: 'method', scope: 'chain', methods, prefix, from };
    }
    case 'other':
      return { at: 'none' };
  }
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
  return scan(text, offset, kind).spot;
}

/** In a script, the method call whose arguments hold the cursor, if any. */
export function scriptCallAt(text: string, offset: number): ScriptCall | undefined {
  return scan(text, offset, 'script').call;
}

function scan(
  text: string,
  offset: number,
  kind: QueryPart | 'script',
): { spot: CompletionSpot; call?: ScriptCall } {
  const stack: Frame[] = [];
  let lastToken: string | undefined;
  /** The last character outside strings and comments that was not a space. */
  let previous = '';
  /** What the statement at the top is so far, and a name that a `(` would call. */
  let head: Head = { at: 'other' };
  let pending: string | undefined;
  /** The collection the current query of a script names (`db.x`, `db.getCollection("x")`, `db["x"]`). */
  let collection: string | undefined;

  const top = (): Frame | undefined => stack[stack.length - 1];

  const spotIn = (
    frame: Frame | undefined,
    prefix: string,
    from: number,
    quoted: boolean,
  ): CompletionSpot => {
    if (!frame) {
      if (kind !== 'script' || quoted) return { at: 'none' };
      return topLevel(prefix, from);
    }
    const pipeline = stack.find((entry) => entry.pipeline !== undefined)?.pipeline;
    if (pipeline !== undefined) {
      return { at: 'pipeline', start: pipeline, ...(collection !== undefined && { collection }) };
    }
    if (frame.options) {
      const options = frame.options;
      if (frame.expect === 'key') {
        const written = new Set(frame.keys);
        return {
          at: 'option',
          options: Object.entries(options)
            .filter(([name]) => !written.has(name))
            .map(([name, kind]) => ({ name, kind })),
          quoted,
          prefix,
          from,
        };
      }
      return choiceSpot(
        frame.key === undefined ? undefined : options[frame.key],
        prefix,
        from,
        quoted,
      );
    }
    if (frame.bracket === '(') {
      const spec = frame.args?.[frame.arg];
      if (!spec) return { at: 'none' };
      if ('name' in spec && spec.name === 'field') {
        return {
          at: 'fieldName',
          ...(collection !== undefined && { collection }),
          quoted,
          prefix,
          from,
        };
      }
      return choiceSpot('options' in spec ? spec.shorthand?.kind : spec.kind, prefix, from, quoted);
    }
    const part = frame.part;
    if (!part) return { at: 'none' };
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

  const choiceSpot = (
    valueKind: ValueKind | undefined,
    prefix: string,
    from: number,
    quoted: boolean,
  ): CompletionSpot => {
    const choices = choicesOf(valueKind).filter((choice) => choice.string || !quoted);
    return choices.length > 0 ? { at: 'choice', choices, quoted, prefix, from } : { at: 'none' };
  };

  const topLevel = (prefix: string, from: number): CompletionSpot => {
    const continues = previous === '.';
    if (!continues && !prefix.includes('.')) {
      return previous === '' || previous === ';' || previous === ')'
        ? { at: 'statement', prefix, from }
        : { at: 'none' };
    }
    const names = prefix.split('.');
    let at: Head = head;
    if (!continues) {
      if (names.shift() !== 'db') return { at: 'none' };
      at = { at: 'db' };
    }
    const last = names.pop() ?? '';
    for (let n = 0; n < names.length; n += 1) at = property(at);
    return methodSpot(at, last, from + prefix.length - last.length);
  };

  /** Reads a name at the top of a statement: `db.users.find` starts one, `.sort` continues it. */
  const topName = (token: string) => {
    const names = token.split('.');
    if (previous !== '.') {
      if (names[0] === 'db') {
        names.shift();
        head = { at: 'db' };
      } else {
        // A bare `find(…)` runs on the tab's collection.
        head = { at: 'collection' };
      }
    }
    pending = names.pop();
    for (let n = 0; n < names.length; n += 1) head = property(head);
  };

  const finish = (spot: CompletionSpot): { spot: CompletionSpot; call?: ScriptCall } => {
    const outer = stack[0];
    if (!outer?.method) return { spot };
    const name = outer.method.name;
    const signature =
      outer.method.scope === 'operation'
        ? SCRIPT_OPERATIONS[name as ScriptOperation].signature
        : CHAIN_METHODS[name as ChainMethod].signature;
    return {
      spot,
      call: {
        method: outer.method,
        signature,
        parameters: signatureParameters(signature),
        argument: outer.arg,
      },
    };
  };

  const push = (bracket: Frame['bracket'], position: number) => {
    const parent = top();
    const frame: Frame = { bracket, expect: 'key', arg: 0 };
    if (bracket === '(') {
      frame.call = lastToken?.split('.').pop();
      frame.part = parent?.part;
      if (!parent && kind === 'script') {
        const call =
          pending === undefined ? { head: { at: 'other' } as Head } : called(head, pending);
        head = call.head;
        pending = undefined;
        frame.args = call.args;
        frame.method = call.method;
      }
    } else if (!parent) {
      frame.part = kind === 'script' ? undefined : kind;
      // db["name"] names a collection.
      if (kind === 'script')
        head = bracket === '[' && head.at === 'db' ? { at: 'collection' } : { at: 'other' };
    } else if (parent.bracket === '(') {
      const spec = parent.args?.[parent.arg];
      if (spec && 'options' in spec) {
        if (bracket === '{') {
          frame.options = spec.options;
          frame.keys = [];
        }
      } else if (spec && 'option' in spec) {
        frame.part = optionPart(spec.option, spec.kind);
      } else if (
        spec?.kind === 'pipeline' ||
        // An update written as a pipeline completes as one.
        (spec?.kind === 'update' && bracket === '[')
      ) {
        if (bracket === '[') frame.pipeline = position;
      } else if (spec?.kind === 'bulkOperations') {
        if (bracket === '[') frame.bulk = 'list';
      } else if (spec?.name === 'filter') {
        frame.part = 'filter';
      } else if (spec?.name === 'keys') {
        // Index keys: fields with a direction, as a sort has.
        frame.part = 'sort';
      } else if (spec?.kind === 'update' || spec?.kind === 'updateOrReplacement') {
        frame.part = 'update';
      }
    } else if (parent.bulk === 'list' && bracket === '{') {
      frame.options = BULK_OPERATION_NAMES;
      frame.keys = [];
      frame.bulk = 'operation';
    } else if (parent.bulk === 'operation' && parent.key !== undefined && bracket === '{') {
      const operation = BULK_OPERATIONS[parent.key as keyof typeof BULK_OPERATIONS] as
        OptionsSpec | undefined;
      if (operation) {
        frame.options = operation;
        frame.keys = [];
      }
    } else if (parent.options) {
      const kind = parent.key === undefined ? undefined : parent.options[parent.key];
      // An update written as a pipeline, inside a bulk operation or findAndModify.
      if (bracket === '[' && (kind === 'update' || kind === 'updateOrReplacement')) {
        frame.pipeline = position;
      } else {
        frame.part = optionPart(parent.key, kind);
      }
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
      if (end === -1 || end >= offset) return finish({ at: 'none' });
      i = end + 1;
      continue;
    }
    if (char === '/' && text.charAt(i + 1) === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1 || end + 2 > offset) return finish({ at: 'none' });
      i = end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      let j = i + 1;
      while (j < text.length && text.charAt(j) !== char && text.charAt(j) !== '\n') {
        j += text.charAt(j) === '\\' ? 2 : 1;
      }
      if (j >= offset) return finish(spotIn(top(), text.slice(i + 1, offset), i + 1, true));
      const content = text.slice(i + 1, j);
      const frame = top();
      if (
        stack.length === 1 &&
        ((frame?.bracket === '(' && frame.call === 'getCollection') || frame?.bracket === '[')
      ) {
        collection = content;
      }
      if (frame?.bracket === '{' && frame.expect === 'key') {
        frame.key = content;
        frame.keys?.push(content);
      }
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
      if (j >= offset) return finish({ at: 'none' });
      i = j + 1;
      while (i < text.length && TOKEN.test(text.charAt(i))) i += 1;
      previous = '/';
      continue;
    }
    if (char === '.' && stack.length === 0 && (previous === ')' || previous === ']')) {
      previous = '.';
      i += 1;
      continue;
    }
    if (TOKEN.test(char) || (char === '-' && /\d/.test(text.charAt(i + 1)))) {
      let j = i + 1;
      while (j < text.length && (TOKEN.test(text.charAt(j)) || text.charAt(j) === '.')) j += 1;
      if (j >= offset) return finish(spotIn(top(), text.slice(i, offset), i, false));
      const token = text.slice(i, j);
      const frame = top();
      if (frame?.bracket === '{' && frame.expect === 'key') {
        frame.key = token;
        frame.keys?.push(token);
      }
      if (stack.length === 0 && kind === 'script') {
        // A name right after a dot continues the chain; otherwise it starts a statement.
        if (previous !== '.') {
          // db.a.b.find: everything between db and the method names the collection.
          const segments = token.split('.');
          collection =
            segments[0] === 'db' && segments.length > 2
              ? segments.slice(1, -1).join('.')
              : undefined;
        }
        topName(token);
      }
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
        push(char, i);
        break;
      case '}':
      case ']':
      case ')':
        stack.pop();
        break;
      case ';':
        head = { at: 'other' };
        pending = undefined;
        break;
    }
    if (char !== '(') lastToken = undefined;
    previous = char;
    i += 1;
  }
  return finish(spotIn(top(), '', offset, false));
}

/** What hover help can explain at a point in query or script text, and where it is written. */
export type HoverTarget = { from: number; to: number } & (
  | { at: 'operation'; operation: ScriptOperation }
  | { at: 'chain'; method: ChainMethod }
  | { at: 'option'; name: string; kind: ValueKind }
  | { at: 'operator'; name: string }
);

/**
 * The method, option or operator under `offset`, if any: the word there,
 * read in the place completion would offer it.
 */
export function hoverTarget(
  text: string,
  offset: number,
  kind: QueryPart | 'script',
): HoverTarget | undefined {
  let from = offset;
  while (from > 0 && TOKEN.test(text.charAt(from - 1))) from -= 1;
  let to = offset;
  while (to < text.length && TOKEN.test(text.charAt(to))) to += 1;
  if (from === to) return undefined;
  const word = text.slice(from, to);
  const spot = completionSpot(text, from, kind);
  const operation = (scope: 'collection' | 'database') => {
    const found = operationNamed(scope, word);
    return found && { from, to, at: 'operation' as const, operation: found };
  };
  switch (spot.at) {
    case 'collection':
      return operation('database');
    case 'statement':
      return operation('collection');
    case 'method':
      if (!spot.methods.includes(word)) return undefined;
      if (spot.scope === 'chain' || word === 'explain') {
        return isChainMethod(word) ? { from, to, at: 'chain', method: word } : undefined;
      }
      return operation('collection');
    case 'option': {
      const option = spot.options.find((entry) => entry.name === word);
      return option && { from, to, at: 'option', name: word, kind: option.kind };
    }
    case 'key':
      return word.startsWith('$') ? { from, to, at: 'operator', name: word } : undefined;
    default:
      return undefined;
  }
}
