// SPDX-License-Identifier: GPL-3.0-or-later

import { helpEntries, type HelpEntry, type HelpTopicName } from '@burrowly/shell/help';

/*
 * The shell input's editor help, without Monaco: what the text before the
 * cursor names (`db.`, a collection, a cursor, `rs.`, …), what to offer
 * there, and which method call the cursor is in. Read from the text only,
 * by a scan rather than a parse: a chain is followed through names, dots and
 * bracketed arguments, and anything it cannot place offers nothing.
 */

/** The object a chain of calls ends at, and for a database, its name when known. */
export interface Receiver {
  topic: HelpTopicName;
  /** For `database`: the database it names (`db` is the shell's; getSiblingDB("x") is x). */
  database?: string;
}

/** Collection methods that return a cursor, and cursor methods that keep it. */
const CURSOR_FROM_COLLECTION = new Set(['find', 'aggregate']);
const CURSOR_BUILDERS = new Set([
  'sort',
  'projection',
  'project',
  'skip',
  'limit',
  'batchSize',
  'hint',
  'collation',
  'comment',
  'maxTimeMS',
  'min',
  'max',
  'returnKey',
  'showRecordId',
  'allowDiskUse',
  'readConcern',
  'pretty',
  'map',
]);
const BULK_FIND_OPTIONS = new Set(['upsert', 'collation', 'hint', 'arrayFilters']);
const BULK_FIND_WRITES = new Set([
  'updateOne',
  'update',
  'replaceOne',
  'deleteOne',
  'delete',
  'removeOne',
  'remove',
]);

/** One step of a chain: a name, and whether it was called (with its first string argument). */
interface Part {
  name: string;
  called: boolean;
  firstString?: string;
}

const isNameChar = (char: string | undefined): boolean => char !== undefined && /[\w$]/.test(char);
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/**
 * The chain that ends just before `end` (the index of a `.`), read backward:
 * `db.items.find({ a: 1 }).sort(…)`. Undefined when it does not start with a
 * plain name.
 */
export function chainBefore(text: string, end: number): string | undefined {
  let index = end - 1;
  for (;;) {
    while (index >= 0 && /\s/.test(text[index] ?? '')) index -= 1;
    const char = text[index];
    if (char !== undefined && CLOSERS[char]) {
      // A bracketed argument list or index: skip to its opener.
      const stack = [char];
      index -= 1;
      while (index >= 0 && stack.length > 0) {
        const at = text[index] ?? '';
        if (at === '"' || at === "'" || at === '`') {
          index -= 1;
          while (index >= 0 && (text[index] !== at || text[index - 1] === '\\')) index -= 1;
        } else if (CLOSERS[at]) {
          stack.push(at);
        } else if (at === CLOSERS[stack.at(-1) ?? '']) {
          stack.pop();
        }
        index -= 1;
      }
      if (stack.length > 0) return undefined;
      continue;
    }
    if (!isNameChar(char)) return undefined;
    while (index >= 0 && isNameChar(text[index])) index -= 1;
    let before = index;
    while (before >= 0 && /\s/.test(text[before] ?? '')) before -= 1;
    if (text[before] === '.' && text[before - 1] !== '.') {
      index = before - 1;
      continue;
    }
    return text.slice(index + 1, end).trim();
  }
}

/** A chain's parts, split at the dots outside brackets. */
function partsOf(chain: string): Part[] {
  const parts: Part[] = [];
  let depth = 0;
  let current = '';
  let quote: string | undefined;
  for (const char of chain) {
    if (quote) {
      current += char;
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') quote = char;
    if ('([{'.includes(char)) depth += 1;
    if (')]}'.includes(char)) depth -= 1;
    if (char === '.' && depth === 0) {
      parts.push(partOf(current));
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(partOf(current));
  return parts;
}

function partOf(text: string): Part {
  const trimmed = text.trim();
  const name = /^[\w$]+/.exec(trimmed)?.[0] ?? '';
  const rest = trimmed.slice(name.length).trim();
  const firstString = /^\(\s*(["'])((?:(?!\1)[^\\]|\\.)*)\1/.exec(rest)?.[2];
  return {
    name,
    called: rest.startsWith('('),
    ...(firstString !== undefined && { firstString }),
  };
}

const methodsOf = (topic: HelpTopicName): Readonly<Record<string, HelpEntry>> => helpEntries(topic);

/** What one more step does to the object a chain is at; undefined when it cannot tell. */
function step(receiver: Receiver, part: Part): Receiver | undefined {
  const { name, called } = part;
  switch (receiver.topic) {
    case 'database':
      if (!called) {
        return Object.hasOwn(methodsOf('database'), name) ? undefined : { topic: 'collection' };
      }
      if (name === 'getCollection') return { topic: 'collection' };
      if (name === 'getSiblingDB') {
        return part.firstString === undefined
          ? { topic: 'database' }
          : { topic: 'database', database: part.firstString };
      }
      if (name === 'getMongo') return { topic: 'mongo' };
      if (name === 'aggregate') return { topic: 'cursor' };
      if (name === 'watch') return { topic: 'changeStream' };
      return undefined;
    case 'collection':
      if (!called) {
        return Object.hasOwn(methodsOf('collection'), name) ? undefined : { topic: 'collection' };
      }
      if (CURSOR_FROM_COLLECTION.has(name)) return { topic: 'cursor' };
      if (name === 'getCollection') return { topic: 'collection' };
      if (name === 'getDB') return { topic: 'database' };
      if (name === 'explain') return { topic: 'explainable' };
      if (name === 'watch') return { topic: 'changeStream' };
      if (name === 'initializeOrderedBulkOp' || name === 'initializeUnorderedBulkOp') {
        return { topic: 'bulk' };
      }
      return undefined;
    case 'cursor':
      return called && CURSOR_BUILDERS.has(name) ? { topic: 'cursor' } : undefined;
    case 'explainable':
      return called && name === 'find' ? { topic: 'cursor' } : undefined;
    case 'bulk':
      if (called && name === 'find') return { topic: 'bulkFind' };
      return called && name === 'insert' ? { topic: 'bulk' } : undefined;
    case 'bulkFind':
      if (called && BULK_FIND_OPTIONS.has(name)) return { topic: 'bulkFind' };
      return called && BULK_FIND_WRITES.has(name) ? { topic: 'bulk' } : undefined;
    case 'mongo':
      if (called && name === 'startSession') return { topic: 'session' };
      return called && name === 'getDB' ? { topic: 'database' } : undefined;
    case 'session':
      return called && name === 'getDatabase' ? { topic: 'database' } : undefined;
    default:
      return undefined;
  }
}

/** The object a chain ends at, from its first name: `db`, `rs` or `sh`. */
export function receiverOf(chain: string, shellDatabase: string): Receiver | undefined {
  const [first, ...rest] = partsOf(chain);
  if (!first || first.called) return undefined;
  let receiver: Receiver | undefined =
    first.name === 'db'
      ? { topic: 'database', database: shellDatabase }
      : first.name === 'rs'
        ? { topic: 'rs' }
        : first.name === 'sh'
          ? { topic: 'sh' }
          : undefined;
  for (const part of rest) {
    if (!receiver) return undefined;
    receiver = step(receiver, part);
  }
  return receiver;
}

/** Whether `offset` is inside a string or a comment on its line (a rough check). */
function inStringOrComment(text: string, offset: number): boolean {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  let quote: string | undefined;
  for (let index = lineStart; index < offset; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char;
    } else if (char === '/' && text[index + 1] === '/') {
      return true;
    }
  }
  return quote !== undefined;
}

/** What the cursor completes: a member of an object, a global name, or a word after `show`. */
export type CompletionContext =
  | { at: 'member'; from: number; receiver: Receiver }
  | { at: 'global'; from: number }
  | { at: 'show'; from: number }
  | { at: 'none' };

export function completionContext(
  text: string,
  offset: number,
  shellDatabase: string,
): CompletionContext {
  if (inStringOrComment(text, offset)) return { at: 'none' };
  const word = /[\w$]*$/.exec(text.slice(0, offset))?.[0] ?? '';
  const from = offset - word.length;
  let before = from - 1;
  while (before >= 0 && /[ \t]/.test(text[before] ?? '')) before -= 1;
  if (text[before] === '.') {
    const chain = chainBefore(text, before);
    const receiver = chain === undefined ? undefined : receiverOf(chain, shellDatabase);
    return receiver ? { at: 'member', from, receiver } : { at: 'none' };
  }
  const line = text.slice(text.lastIndexOf('\n', from - 1) + 1, from);
  if (/^\s*show\s+$/.test(line)) return { at: 'show', from };
  if (/[\w$)\]"'`]$/.test(line.trimEnd()) && line.trimEnd() !== line) return { at: 'none' };
  return { at: 'global', from };
}

/** An entry to offer: what it is, how it is called, and what it does. */
export interface ShellCompletion {
  label: string;
  kind: 'method' | 'collection' | 'global' | 'word';
  insertText: string;
  detail?: string;
  documentation?: string;
}

/** Shell words and helpers offered where any global name may go. */
const SHELL_GLOBALS: ShellCompletion[] = [
  ...['use', 'show', 'it', 'cls'].map((name) => ({
    label: name,
    kind: 'word' as const,
    insertText: name,
  })),
  ...['db', 'rs', 'sh', 'help', 'print', 'printjson'].map((name) => ({
    label: name,
    kind: 'global' as const,
    insertText: name,
  })),
];

const SHOW_WORDS = ['dbs', 'collections', 'users', 'roles', 'profile'];
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** Methods of a topic, each with how it is called and what it does. */
export function methodCompletions(topic: HelpTopicName): ShellCompletion[] {
  return Object.entries(methodsOf(topic)).map(([name, entry]) => ({
    label: name,
    kind: 'method',
    insertText: name,
    detail: entry.usage,
    documentation: entry.summary,
  }));
}

/**
 * What to offer in a context. After `db.`, the database's collections too:
 * a name that is not an identifier goes in as `getCollection("…")`.
 */
export function completions(
  context: CompletionContext,
  sources: { collections: readonly string[]; globals: readonly string[] },
): ShellCompletion[] {
  switch (context.at) {
    case 'none':
      return [];
    case 'show':
      return SHOW_WORDS.map((name) => ({ label: name, kind: 'word', insertText: name }));
    case 'global': {
      const known = new Set(SHELL_GLOBALS.map(({ label }) => label));
      return [
        ...SHELL_GLOBALS,
        ...sources.globals
          .filter((name) => !known.has(name))
          .map((name) => ({ label: name, kind: 'global' as const, insertText: name })),
      ];
    }
    case 'member': {
      const methods = methodCompletions(context.receiver.topic);
      if (context.receiver.topic !== 'database') return methods;
      const names = new Set(methods.map(({ label }) => label));
      const collections = sources.collections
        .filter((name) => !names.has(name))
        .map((name) => ({
          label: name,
          kind: 'collection' as const,
          insertText: IDENTIFIER.test(name) ? name : `getCollection(${JSON.stringify(name)})`,
        }));
      return [...collections, ...methods];
    }
  }
}

/** The method call the cursor is in, for argument hints: its help, and the argument it is at. */
export interface CallHint {
  entry: HelpEntry;
  parameters: string[];
  argument: number;
}

/** The parameters a usage names: `find(filter?, projection?, options?)`. */
export function parametersOf(usage: string): string[] {
  const open = usage.indexOf('(');
  const close = usage.lastIndexOf(')');
  if (open < 0 || close <= open + 1) return [];
  return usage
    .slice(open + 1, close)
    .split(/,\s*(?![^[]*\])/)
    .map((parameter) => parameter.trim())
    .filter(Boolean);
}

export function callAt(text: string, offset: number, shellDatabase: string): CallHint | undefined {
  let depth = 0;
  let argument = 0;
  for (let index = offset - 1; index >= 0; index -= 1) {
    const char = text[index] ?? '';
    if (')]}'.includes(char)) depth += 1;
    else if ('[{'.includes(char)) {
      if (depth === 0) return undefined;
      depth -= 1;
    } else if (char === '(') {
      if (depth > 0) {
        depth -= 1;
        continue;
      }
      // The method name and the object it is called on.
      let nameEnd = index;
      while (nameEnd > 0 && /\s/.test(text[nameEnd - 1] ?? '')) nameEnd -= 1;
      let nameStart = nameEnd;
      while (nameStart > 0 && isNameChar(text[nameStart - 1])) nameStart -= 1;
      const name = text.slice(nameStart, nameEnd);
      if (!name || text[nameStart - 1] !== '.') return undefined;
      const chain = chainBefore(text, nameStart - 1);
      const receiver = chain === undefined ? undefined : receiverOf(chain, shellDatabase);
      const entry = receiver ? methodsOf(receiver.topic)[name] : undefined;
      if (!entry) return undefined;
      return { entry, parameters: parametersOf(entry.usage), argument };
    } else if (char === ',' && depth === 0) {
      argument += 1;
    }
  }
  return undefined;
}

/** The help for the name at `offset`: a method of what precedes it, or a shell global. */
export function hoverAt(
  text: string,
  offset: number,
  shellDatabase: string,
): { from: number; to: number; entry: HelpEntry } | undefined {
  let from = offset;
  while (from > 0 && isNameChar(text[from - 1])) from -= 1;
  let to = offset;
  while (to < text.length && isNameChar(text[to])) to += 1;
  const name = text.slice(from, to);
  if (!name) return undefined;
  let before = from - 1;
  while (before >= 0 && /\s/.test(text[before] ?? '')) before -= 1;
  if (text[before] === '.') {
    const chain = chainBefore(text, before);
    const receiver = chain === undefined ? undefined : receiverOf(chain, shellDatabase);
    const entry = receiver ? methodsOf(receiver.topic)[name] : undefined;
    return entry ? { from, to, entry } : undefined;
  }
  const shell = methodsOf('shell');
  const global =
    name === 'show'
      ? shell['showDbs']
      : name === 'rs' || name === 'sh'
        ? shell['rsHelp']
        : shell[name];
  return global ? { from, to, entry: global } : undefined;
}
