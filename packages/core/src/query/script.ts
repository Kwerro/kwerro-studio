// SPDX-License-Identifier: GPL-3.0-or-later

import { QUERY_TEXT_MAX_LENGTH, type Query, type Sort } from '@burrowly/shared';
import type { QueryParseResult, QuerySyntaxError } from './errors';
import { sortText } from './format';
import {
  IDENTIFIER_START,
  ParseFailure,
  Parser,
  parseQuerySort,
  type QueryParseOptions,
} from './parse';

/*
 * Script mode: the whole query as one shell-style chain,
 *
 *   db.users.find({ age: { $gte: 30 } }, { name: 1 }).sort({ age: -1 }).skip(10).limit(50)
 *
 * The collection may be written `db.users`, `db.getCollection("users")`,
 * `db["users"]` or left out (`find(…)…`). After `find` come `sort`,
 * `projection`, `skip` and `limit`, each at most once and in any order.
 * Any other method (`drop`, `forEach`, `aggregate` …) is a syntax error:
 * this is the same literal grammar as Fields mode, not JavaScript, and
 * nothing is evaluated.
 */

export interface QueryScript extends Query {
  /** Where the statement starts. */
  start: number;
  /** The collection the script names, if it names one, and where. */
  collection?: { name: string; offset: number; length: number };
  /** Where the `.sort(…)` call is written, from its dot to its closing parenthesis. */
  sortCall?: { start: number; end: number };
  /** The end of the last call, where a new call would be added. */
  end: number;
}

/** Every query in a script, and the syntax errors of those that could not be read. */
export interface QueryScripts {
  statements: QueryScript[];
  errors: QuerySyntaxError[];
}

/** A line that starts a query: a parser that hit an error picks up again there. */
const STATEMENT_START = /^[ \t]*(?:db\b|find\s*\()/;

type Method = 'sort' | 'projection' | 'skip' | 'limit';
const METHODS = new Set<string>(['sort', 'projection', 'skip', 'limit']);

class ScriptParser extends Parser {
  /** The whole text as at most one query (empty text is the whole collection). */
  script(): QueryScript {
    this.skipSpace();
    if (this.pos === this.text.length) {
      return { filter: '', projection: '', sort: '', skip: 0, limit: 0, start: 0, end: 0 };
    }
    const result = this.statement();
    this.skipSpace();
    if (this.pos < this.text.length) this.fail('trailingInput', this.pos, this.text.length);
    return result;
  }

  /**
   * Every query in the text, one after another (a new query starts where a
   * chain ends; a semicolon may close each). After an error the parser
   * resumes at the next line that starts a query, so one broken query does
   * not hide the others.
   */
  statements(): QueryScripts {
    const statements: QueryScript[] = [];
    const errors: QuerySyntaxError[] = [];
    for (;;) {
      try {
        this.skipSpace();
        if (this.pos >= this.text.length) break;
        statements.push(this.statement());
      } catch (error: unknown) {
        if (!(error instanceof ParseFailure)) throw error;
        errors.push(error.detail);
        if (!this.resume(error.detail.offset)) break;
      }
    }
    return { statements, errors };
  }

  /** Moves to the next line after `offset` that starts a query; false when there is none. */
  private resume(offset: number): boolean {
    let lineBreak = this.text.indexOf('\n', offset);
    while (lineBreak !== -1) {
      const lineStart = lineBreak + 1;
      if (STATEMENT_START.test(this.text.slice(lineStart, lineStart + 200))) {
        this.pos = lineStart;
        return true;
      }
      lineBreak = this.text.indexOf('\n', lineStart);
    }
    this.pos = this.text.length;
    return false;
  }

  /** One query, from `db` or `find` to the end of its chain (and a semicolon, if any). */
  private statement(): QueryScript {
    const result: QueryScript = {
      filter: '',
      projection: '',
      sort: '',
      skip: 0,
      limit: 0,
      start: this.pos,
      end: this.pos,
    };
    if (!IDENTIFIER_START.test(this.peek())) this.fail('notAQueryScript', this.pos);

    const firstStart = this.pos;
    let method = this.identifierName();
    let methodStart = firstStart;
    if (method === 'db') {
      ({ method, methodStart } = this.target(result));
    }
    if (method !== 'find') {
      this.fail(
        method === 'db' || methodStart === firstStart ? 'notAQueryScript' : 'unsupportedMethod',
        methodStart,
        methodStart + method.length,
      );
    }
    this.find(result, methodStart);

    const seen = new Set<Method>(result.projection ? ['projection'] : []);
    for (;;) {
      this.skipSpace();
      if (this.peek() !== '.') break;
      const callStart = this.pos;
      this.pos += 1;
      this.skipSpace();
      this.expectMore();
      if (!IDENTIFIER_START.test(this.peek())) this.fail('unexpectedToken', this.pos);
      const nameStart = this.pos;
      const name = this.identifierName();
      if (!METHODS.has(name)) this.fail('unsupportedMethod', nameStart, this.pos);
      const call = name as Method;
      if (seen.has(call)) this.fail('duplicateMethod', nameStart, this.pos);
      seen.add(call);
      this.call(result, call, nameStart);
      if (call === 'sort') result.sortCall = { start: callStart, end: this.pos };
      result.end = this.pos;
    }
    if (this.peek() === ';') this.pos += 1;
    return result;
  }

  /** After `db`: the collection, and the name of the method that follows it. */
  private target(result: QueryScript): { method: string; methodStart: number } {
    this.skipSpace();
    this.expectMore();
    if (this.peek() === '[') {
      this.pos += 1;
      this.skipSpace();
      this.collectionString(result);
      this.skipSpace();
      this.expectMore();
      if (this.peek() !== ']') this.fail('unexpectedToken', this.pos);
      this.pos += 1;
      return this.nextMethod();
    }
    if (this.peek() !== '.') this.fail('notAQueryScript', 0, this.pos);
    this.pos += 1;
    this.skipSpace();
    this.expectMore();
    if (!IDENTIFIER_START.test(this.peek())) this.fail('unexpectedToken', this.pos);
    const start = this.pos;
    const first = this.identifierName();
    this.skipSpace();
    if (first === 'getCollection' && this.peek() === '(') {
      this.pos += 1;
      this.skipSpace();
      this.collectionString(result);
      this.skipSpace();
      this.expectMore();
      if (this.peek() !== ')') this.fail('invalidArguments', start, this.pos + 1);
      this.pos += 1;
      return this.nextMethod();
    }
    // db.a.b.find(…): every name before the one called is part of the collection's name.
    const segments = [first];
    let end = start + first.length;
    for (;;) {
      if (this.peek() === '(') {
        const method = segments.pop() ?? '';
        if (segments.length === 0) this.fail('notAQueryScript', start, end);
        const name = segments.join('.');
        result.collection = { name, offset: start, length: name.length };
        return { method, methodStart: end - method.length };
      }
      if (this.peek() !== '.') this.fail('notAQueryScript', start, this.pos);
      this.pos += 1;
      this.skipSpace();
      this.expectMore();
      if (!IDENTIFIER_START.test(this.peek())) this.fail('unexpectedToken', this.pos);
      segments.push(this.identifierName());
      end = this.pos;
      this.skipSpace();
    }
  }

  private collectionString(result: QueryScript): void {
    const start = this.pos;
    const quote = this.peek();
    if (quote !== '"' && quote !== "'") this.fail('invalidArguments', start);
    const name = this.string();
    result.collection = { name, offset: start, length: this.pos - start };
  }

  /** `.name` after the collection, up to (not including) its parenthesis. */
  private nextMethod(): { method: string; methodStart: number } {
    this.skipSpace();
    this.expectMore();
    if (this.peek() !== '.') this.fail('notAQueryScript', this.pos);
    this.pos += 1;
    this.skipSpace();
    this.expectMore();
    if (!IDENTIFIER_START.test(this.peek())) this.fail('unexpectedToken', this.pos);
    const methodStart = this.pos;
    const method = this.identifierName();
    this.skipSpace();
    return { method, methodStart };
  }

  /** `find(filter?, projection?)`, with `pos` before its parenthesis. */
  private find(result: QueryScript, nameStart: number): void {
    const [filter, projection] = this.documentArguments(nameStart, 2);
    result.filter = filter?.text ?? '';
    result.projection = projection?.text ?? '';
    result.end = this.pos;
  }

  private call(result: QueryScript, method: Method, nameStart: number): void {
    if (method === 'skip' || method === 'limit') {
      this.skipSpace();
      this.expectMore();
      if (this.peek() !== '(') this.fail('unexpectedToken', this.pos);
      this.pos += 1;
      this.skipSpace();
      if (this.peek() === ')') this.fail('invalidArguments', nameStart, this.pos + 1);
      const argStart = this.pos;
      const value = this.value();
      const argEnd = this.pos;
      const count =
        value.type === 'int32' || value.type === 'int64' || value.type === 'double'
          ? Number(value.value)
          : Number.NaN;
      if (!Number.isSafeInteger(count) || count < 0 || Object.is(count, -0)) {
        this.fail('invalidCount', argStart, argEnd);
      }
      this.skipSpace();
      this.expectMore();
      if (this.peek() !== ')') this.fail('invalidArguments', nameStart, this.pos + 1);
      this.pos += 1;
      result[method] = count;
      return;
    }
    const [argument] = this.documentArguments(nameStart, 1, true);
    const text = argument?.text ?? '';
    if (method === 'projection') {
      result.projection = text;
      return;
    }
    const sort = parseQuerySort(text);
    if (!sort.ok) {
      const at = (argument?.start ?? 0) + sort.error.offset;
      this.fail(sort.error.code, at, at + sort.error.length);
    }
    result.sort = text;
  }

  /**
   * Arguments that must be documents: their source text and where it starts.
   * With `exactly`, the call must have one argument per slot.
   */
  private documentArguments(
    nameStart: number,
    slots: number,
    exactly = false,
  ): { text: string; start: number }[] {
    this.skipSpace();
    this.expectMore();
    if (this.peek() !== '(') this.fail('unexpectedToken', this.pos);
    this.pos += 1;
    const texts: { text: string; start: number }[] = [];
    this.skipSpace();
    while (this.peek() !== ')') {
      this.expectMore();
      const argStart = this.pos;
      const value = this.value();
      if (value.type !== 'document') this.fail('expectedDocument', argStart, this.pos);
      texts.push({ text: this.text.slice(argStart, this.pos), start: argStart });
      if (!this.separator(')')) break;
    }
    this.pos += 1; // )
    if (texts.length > slots || (exactly && texts.length !== slots)) {
      this.fail('invalidArguments', nameStart, this.pos);
    }
    return texts;
  }
}

/** Reads a Script-mode query. Empty text is the whole collection. */
export function parseQueryScript(
  text: string,
  options: QueryParseOptions = {},
): QueryParseResult<QueryScript> {
  if (text.length > QUERY_TEXT_MAX_LENGTH) {
    return {
      ok: false,
      error: {
        code: 'tooLong',
        offset: QUERY_TEXT_MAX_LENGTH,
        length: text.length - QUERY_TEXT_MAX_LENGTH,
      },
    };
  }
  try {
    return { ok: true, value: new ScriptParser(text, options.now ?? Date.now).script() };
  } catch (error: unknown) {
    if (error instanceof ParseFailure) return { ok: false, error: error.detail };
    throw error;
  }
}

/** Reads a script that may hold several queries. */
export function parseQueryScripts(text: string, options: QueryParseOptions = {}): QueryScripts {
  if (text.length > QUERY_TEXT_MAX_LENGTH) {
    return {
      statements: [],
      errors: [
        {
          code: 'tooLong',
          offset: QUERY_TEXT_MAX_LENGTH,
          length: text.length - QUERY_TEXT_MAX_LENGTH,
        },
      ],
    };
  }
  return new ScriptParser(text, options.now ?? Date.now).statements();
}

/**
 * The queries to run for a selection in the script: those it touches, or
 * with only a cursor, the query the cursor is in (on a line between queries,
 * the one above it, else the first below).
 */
export function statementsAt(
  statements: QueryScript[],
  selection: { start: number; end: number },
): QueryScript[] {
  if (selection.end > selection.start) {
    return statements.filter(
      (statement) => statement.start < selection.end && statementEnd(statement) > selection.start,
    );
  }
  const cursor = selection.start;
  const inside = statements.find(
    (statement) => statement.start <= cursor && cursor <= statementEnd(statement),
  );
  if (inside) return [inside];
  const above = statements.filter((statement) => statementEnd(statement) < cursor).at(-1);
  const below = statements.find((statement) => statement.start > cursor);
  const chosen = above ?? below;
  return chosen ? [chosen] : [];
}

/** Where a statement's text ends, including a closing semicolon. */
function statementEnd(statement: QueryScript): number {
  return statement.end + 1;
}

/** Collection names written `db.name`; others use `db.getCollection("…")`. */
const BARE_COLLECTION = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

/** The Script-mode text for a query typed in Fields mode. */
export function queryScriptText(query: Query, collection: string): string {
  const target = BARE_COLLECTION.test(collection)
    ? `db.${collection}`
    : `db.getCollection(${JSON.stringify(collection)})`;
  const filter = query.filter.trim() || '{}';
  const projection = query.projection.trim();
  const lines = [`${target}.find(${projection ? `${filter}, ${projection}` : filter})`];
  if (query.sort.trim()) lines.push(`  .sort(${query.sort.trim()})`);
  if (query.skip > 0) lines.push(`  .skip(${query.skip})`);
  if (query.limit > 0) lines.push(`  .limit(${query.limit})`);
  return lines.join('\n');
}

/**
 * The script with its sort replaced by `sort`, leaving everything else as
 * written: the `.sort(…)` call is rewritten, added after the last call, or
 * removed for no sort. Undefined when the script does not parse.
 */
export function withScriptSort(text: string, sort: Sort): string | undefined {
  const parsed = parseQueryScript(text);
  if (!parsed.ok) return undefined;
  const { sortCall, end } = parsed.value;
  const replacement = sort.length > 0 ? `.sort(${sortText(sort)})` : '';
  if (sortCall) {
    // Removing the call also removes the line break and indent before it.
    const start = replacement ? sortCall.start : text.slice(0, sortCall.start).trimEnd().length;
    return text.slice(0, start) + replacement + text.slice(sortCall.end);
  }
  if (!replacement) return text;
  if (text.trim() === '') return text;
  return `${text.slice(0, end)}\n  ${replacement}${text.slice(end)}`;
}
