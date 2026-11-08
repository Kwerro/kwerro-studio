// SPDX-License-Identifier: GPL-3.0-or-later

import { QUERY_TEXT_MAX_LENGTH, type Query, type Sort } from '@burrowly/shared';
import type { BsonValue } from '../ejson/value';
import type { QueryParseResult, QuerySyntaxError, QueryErrorCode } from './errors';
import { sortText } from './format';
import {
  IDENTIFIER_START,
  ParseFailure,
  Parser,
  parseQuerySort,
  type QueryParseOptions,
} from './parse';
import {
  BULK_OPERATIONS,
  BULK_REQUIRED,
  CHAIN_METHODS,
  LEFT_TO_SHELL,
  READ_CONCERNS,
  SCRIPT_OPERATIONS,
  VERBOSITIES,
  isChainMethod,
  methodsOf,
  operationNamed,
  type ArgumentName,
  type ArgumentSpec,
  type ChainMethod,
  type DeprecatedWrite,
  type OperationSpec,
  type ScriptHintCode,
  type StatementOperation,
  type ValueKind,
  type Verbosity,
} from './script-methods';

/*
 * Script mode: shell-style statements, one after another, such as
 *
 *   db.users.find({ age: { $gte: 30 } }, { name: 1 }).sort({ age: -1 }).limit(50)
 *   db.users.countDocuments({ active: true })
 *   db.getCollectionNames()
 *
 * The collection may be written `db.users`, `db.getCollection("users")`,
 * `db["users"]` or left out (`find(…)…`). Which methods exist, what their
 * arguments must be and what may follow them is the table in
 * script-methods.ts. Every argument is a literal in the same grammar as
 * Fields mode; this is not JavaScript, and nothing is evaluated.
 */

/** An argument or option as written: its value, its text and where it sits. */
export interface ScriptValue {
  value: BsonValue;
  text: string;
  start: number;
  end: number;
}

/** A note on a method that runs but is worth a word, such as a deprecated one. */
export interface ScriptHint {
  code: ScriptHintCode;
  offset: number;
  length: number;
  /** For a deprecated write: the method it runs as. */
  runsAs?: string;
}

/** The collection a statement names, and where. */
export interface ScriptCollection {
  name: string;
  offset: number;
  length: number;
}

/** A `find` statement as Fields mode holds it: its filter, projection, sort, skip and limit. */
export interface QueryScript extends Query {
  /** Where the statement starts. */
  start: number;
  /** The collection the script names, if it names one, and where. */
  collection?: ScriptCollection;
  /** Where the `.sort(…)` call is written, from its dot to its closing parenthesis. */
  sortCall?: { start: number; end: number };
  /** The end of the last call, where a new call would be added. */
  end: number;
}

/** What a chain's last call turns a cursor into: a number. */
export type ScriptEnding = 'count' | 'size' | 'itcount';

/** One statement of a script, read into the operation it names. */
export interface ScriptStatement {
  /** What runs: a deprecated write is read as the modern operation it runs as. */
  operation: StatementOperation;
  /** Where the statement starts, and where its last call ends (before any semicolon). */
  start: number;
  end: number;
  /** Where the method's name is written. */
  method: { start: number; end: number };
  /** The collection it names; absent for a bare `find(…)` and for `db` methods. */
  collection?: ScriptCollection;
  /** Its positional arguments, by name. */
  args: Partial<Record<ArgumentName, ScriptValue>>;
  /** Its options, from an options document and from the chain, by option name. */
  options: Partial<Record<string, ScriptValue>>;
  /** `count()`, `size()` or `itcount()` at the end of a chain. */
  ending?: ScriptEnding;
  /** Set by `.explain(…)` at the end, or `explain(…)` before the method. */
  explain?: Verbosity;
  hints: ScriptHint[];
  /** For `find`, the query in the shape Fields mode and paging use. */
  query?: QueryScript;
}

/** Every statement in a script, and the syntax errors of those that could not be read. */
export interface ScriptStatements {
  statements: ScriptStatement[];
  errors: QuerySyntaxError[];
}

/** @deprecated The old name, kept for callers that read only finds. */
export type QueryScripts = ScriptStatements;

/** Collection methods that may be written without `db.collection.` in front. */
const BARE_METHODS = methodsOf('collection');

/** A line that starts a statement: a parser that hit an error picks up again there. */
const STATEMENT_START = new RegExp(`^[ \\t]*(?:db\\b|(?:${BARE_METHODS.join('|')})\\s*\\()`);

/** Options a find chain may hold and still be shown, paged and edited like a Fields query. */
const PLAIN_FIND_OPTIONS = new Set(['projection', 'sort', 'skip', 'limit']);

const TRUE: BsonValue = { type: 'boolean', value: true };

function isCount(value: BsonValue): boolean {
  if (value.type !== 'int32' && value.type !== 'int64' && value.type !== 'double') return false;
  const count = Number(value.value);
  return Number.isSafeInteger(count) && count >= 0 && !Object.is(count, -0);
}

const oneOf = (value: BsonValue, list: readonly string[]): boolean =>
  value.type === 'string' && list.includes(value.value);

/** Whether a value is of a kind (sorts are checked further by the caller). */
export function fitsKind(kind: ValueKind, value: BsonValue): boolean {
  if (typeof kind === 'object') return oneOf(value, kind.oneOf);
  switch (kind) {
    case 'document':
    case 'sort':
      return value.type === 'document';
    case 'pipeline':
      return value.type === 'array' && value.items.every((item) => item.type === 'document');
    case 'array':
      return value.type === 'array';
    case 'string':
      return value.type === 'string';
    case 'count':
      return isCount(value);
    case 'boolean':
      return value.type === 'boolean';
    case 'hint':
    case 'command':
      return value.type === 'string' || value.type === 'document';
    case 'documentOrBoolean':
      return value.type === 'document' || value.type === 'boolean';
    case 'readConcern':
      if (value.type === 'document') {
        const [only, extra] = value.fields;
        return only !== undefined && extra === undefined && only[0] === 'level'
          ? oneOf(only[1], READ_CONCERNS)
          : false;
      }
      return oneOf(value, READ_CONCERNS);
    case 'verbosity':
      return value.type === 'boolean' || oneOf(value, VERBOSITIES);
    case 'timestamp':
      return value.type === 'timestamp';
    case 'update':
      return isUpdate(value);
    case 'replacement':
      return isReplacement(value);
    case 'updateOrReplacement':
      return isUpdate(value) || isReplacement(value);
    case 'documents':
      return value.type === 'array' && value.items.every((item) => item.type === 'document');
    case 'documentOrDocuments':
      return value.type === 'document' || fitsKind('documents', value);
    case 'bulkOperations':
      return value.type === 'array' && value.items.length > 0 && value.items.every(isBulkOperation);
    case 'indexNames':
      return (
        value.type === 'string' ||
        (value.type === 'array' &&
          value.items.length > 0 &&
          value.items.every((item) => item.type === 'string'))
      );
    case 'nameOrDocument':
      return value.type === 'string' || value.type === 'document';
    case 'profilingLevel':
      return isCount(value) && 'value' in value && Number(value.value) <= 2;
    case 'opid':
      return isCount(value) || (value.type === 'string' && /^[^:]+:\d+$/.test(value.value));
    case 'writeConcern':
      return (
        value.type === 'document' &&
        value.fields.every(([key, field]) =>
          key === 'w'
            ? isCount(field) || field.type === 'string'
            : key === 'j'
              ? field.type === 'boolean'
              : key === 'wtimeout'
                ? isCount(field)
                : false,
        )
      );
    case 'any':
      return true;
  }
}

/** An update: a document of `$` operators, or a pipeline. */
function isUpdate(value: BsonValue): boolean {
  if (value.type === 'array') {
    return value.items.length > 0 && value.items.every((item) => item.type === 'document');
  }
  return (
    value.type === 'document' &&
    value.fields.length > 0 &&
    value.fields.every(([key]) => key.startsWith('$'))
  );
}

/** A whole document to store: no `$` operators at its top. */
function isReplacement(value: BsonValue): boolean {
  return value.type === 'document' && value.fields.every(([key]) => !key.startsWith('$'));
}

/** One operation of a bulkWrite: `{ updateOne: { filter: …, update: … } }` and the like. */
function isBulkOperation(value: BsonValue): boolean {
  if (value.type !== 'document' || value.fields.length !== 1) return false;
  const [[name, body] = ['', value]] = value.fields;
  if (!Object.hasOwn(BULK_OPERATIONS, name) || body.type !== 'document') return false;
  const operation = name as keyof typeof BULK_OPERATIONS;
  const fields: Readonly<Record<string, ValueKind>> = BULK_OPERATIONS[operation];
  const present = new Set(body.fields.map(([key]) => key));
  return (
    BULK_REQUIRED[operation].every((key) => present.has(key)) &&
    body.fields.every(
      ([key, field]) => Object.hasOwn(fields, key) && fitsKind(fields[key] ?? 'any', field),
    )
  );
}

/** The syntax error for an argument that is not of its kind. */
function kindError(kind: ValueKind): QueryErrorCode {
  if (kind === 'document' || kind === 'sort') return 'expectedDocument';
  if (kind === 'pipeline' || kind === 'array') return 'expectedArray';
  if (kind === 'string') return 'expectedString';
  if (kind === 'count') return 'invalidCount';
  if (kind === 'update' || kind === 'updateOrReplacement') return 'expectedUpdate';
  if (kind === 'replacement') return 'expectedReplacement';
  if (kind === 'bulkOperations') return 'invalidBulkOperation';
  if (kind === 'documents') return 'expectedArray';
  return 'invalidArguments';
}

/** The verbosity an explain argument asks for; none is `queryPlanner`, as in the shell. */
function verbosityOf(value: BsonValue | undefined): Verbosity {
  if (value?.type === 'boolean') return value.value ? 'allPlansExecution' : 'queryPlanner';
  if (value?.type === 'string' && (VERBOSITIES as readonly string[]).includes(value.value)) {
    return value.value as Verbosity;
  }
  return 'queryPlanner';
}

/** A count option's number (0 when absent). */
export function countOption(value: ScriptValue | undefined): number {
  const bson = value?.value;
  return bson && isCount(bson) && 'value' in bson ? Number(bson.value) : 0;
}

class ScriptParser extends Parser {
  /** The whole text as at most one statement (empty text is undefined). */
  single(): ScriptStatement | undefined {
    this.skipSpace();
    if (this.pos === this.text.length) return undefined;
    const result = this.statement();
    this.skipSpace();
    if (this.pos < this.text.length) this.fail('trailingInput', this.pos, this.text.length);
    return result;
  }

  /**
   * Every statement in the text, one after another (a new one starts where
   * a chain ends; a semicolon may close each). After an error the parser
   * resumes at the next line that starts a statement, so one broken
   * statement does not hide the others.
   */
  statements(): ScriptStatements {
    const statements: ScriptStatement[] = [];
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

  /** Moves to the next line after `offset` that starts a statement; false when there is none. */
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

  /** One statement, from `db` or a bare method to the end of its chain (and a semicolon). */
  private statement(): ScriptStatement {
    const start = this.pos;
    if (!IDENTIFIER_START.test(this.peek())) this.fail('notAQueryScript', this.pos);

    const first = this.identifierName();
    let scope: OperationSpec['scope'] = 'collection';
    let method = first;
    let methodStart = start;
    let collection: ScriptCollection | undefined;
    if (first === 'db') {
      ({ scope, method, methodStart, collection } = this.target());
    } else if (LEFT_TO_SHELL.statement.has(first)) {
      this.fail('leftToShell', start, this.pos);
    } else if (!operationNamed('collection', first)) {
      this.fail('notAQueryScript', start, this.pos);
    }

    let explain: Verbosity | undefined;
    if (scope === 'collection' && method === 'explain') {
      // db.coll.explain(verbosity?).find(…): explains the method that follows.
      const values = this.callArguments(
        [{ name: 'verbosity', kind: 'verbosity', optional: true }],
        methodStart,
      );
      explain = verbosityOf(values[0]?.value);
      const next = this.nextMethod();
      method = next.method;
      methodStart = next.methodStart;
      const named = operationNamed('collection', method);
      if (!named) this.unknownMethod(scope, method, methodStart);
      if (!(SCRIPT_OPERATIONS[named] as OperationSpec).explainable) {
        this.fail('notInChain', methodStart, methodStart + method.length);
      }
    }

    const named = operationNamed(scope, method);
    if (!named) return this.unknownMethod(scope, method, methodStart);
    const spec: OperationSpec = SCRIPT_OPERATIONS[named];
    const statement: ScriptStatement = {
      // A deprecated write is set to what it runs as once its arguments are read.
      operation: named as StatementOperation,
      start,
      end: this.pos,
      method: { start: methodStart, end: methodStart + method.length },
      args: {},
      options: {},
      hints: [],
      ...(collection && { collection }),
      ...(explain && { explain }),
    };
    this.methodArguments(statement, spec.args, methodStart);
    if (spec.runsAs) {
      statement.operation = this.modernWrite(statement, named as DeprecatedWrite);
      this.hint(statement, 'writeIsDeprecated', statement.method.start, statement.method.end);
      const hint = statement.hints.at(-1);
      if (hint) hint.runsAs = SCRIPT_OPERATIONS[statement.operation].method;
    } else if (spec.hint) {
      this.hint(statement, spec.hint, statement.method.start, statement.method.end);
    }
    statement.end = this.pos;

    const sortCall = this.chain(statement, spec);
    if (statement.operation === 'find') statement.query = findQuery(statement, sortCall);
    if (this.peek() === ';') this.pos += 1;
    return statement;
  }

  /**
   * A deprecated write read as the modern operation it runs as, with its
   * arguments and options moved to where that operation keeps them, as
   * the shell runs them. Returns the operation.
   */
  private modernWrite(statement: ScriptStatement, deprecated: DeprecatedWrite): StatementOperation {
    const { args, options } = statement;
    const flag = (name: string): boolean => {
      const value = options[name]?.value;
      delete options[name];
      return value?.type === 'boolean' && value.value;
    };
    const wrong = (name: string) => {
      const value = options[name];
      if (value) this.fail('invalidOption', value.start, value.end);
    };
    const option = (name: string, value: BsonValue, at: ScriptValue) => {
      options[name] = { value, text: '', start: at.start, end: at.end };
    };
    switch (deprecated) {
      case 'insert': {
        const documents = args.documents;
        if (documents?.value.type !== 'document') return 'insertMany';
        delete args.documents;
        args.document = documents;
        delete options['ordered'];
        return 'insertOne';
      }
      case 'update': {
        const update = args.update;
        const many = flag('multi');
        if (!update || isUpdate(update.value)) return many ? 'updateMany' : 'updateOne';
        // A whole document: the shell replaces the one document it matches.
        if (many) this.fail('expectedUpdate', update.start, update.end);
        wrong('arrayFilters');
        delete args.update;
        args.replacement = update;
        return 'replaceOne';
      }
      case 'remove':
        return flag('justOne') ? 'deleteOne' : 'deleteMany';
      case 'save': {
        const document = args.document;
        const id =
          document?.value.type === 'document'
            ? document.value.fields.find(([key]) => key === '_id')?.[1]
            : undefined;
        if (!document || !id) return 'insertOne';
        // With an _id, the shell replaces that document, or inserts it when there is none.
        delete args.document;
        args.replacement = document;
        args.filter = {
          value: { type: 'document', fields: [['_id', id]] },
          text: '',
          start: document.start,
          end: document.end,
        };
        option('upsert', TRUE, document);
        return 'replaceOne';
      }
      case 'findAndModify': {
        const query = options['query'];
        delete options['query'];
        args.filter = query ?? {
          value: { type: 'document', fields: [] },
          text: '{}',
          start: statement.method.start,
          end: statement.method.end,
        };
        const fields = options['fields'];
        delete options['fields'];
        if (fields) options['projection'] = fields;
        const returnsNew = options['new'];
        if (flag('new') && returnsNew) {
          option('returnDocument', { type: 'string', value: 'after' }, returnsNew);
        }
        const update = options['update'];
        delete options['update'];
        const removeValue = options['remove'];
        if (flag('remove')) {
          if (update) this.fail('invalidOption', update.start, update.end);
          for (const name of [
            'upsert',
            'arrayFilters',
            'returnDocument',
            'bypassDocumentValidation',
          ]) {
            wrong(name);
          }
          return 'findOneAndDelete';
        }
        if (!update) {
          const at = removeValue ?? { start: statement.method.start, end: this.pos };
          return this.fail('invalidArguments', at.start, at.end);
        }
        if (isUpdate(update.value)) {
          args.update = update;
          return 'findOneAndUpdate';
        }
        if (!isReplacement(update.value)) this.fail('expectedUpdate', update.start, update.end);
        wrong('arrayFilters');
        args.replacement = update;
        return 'findOneAndReplace';
      }
    }
  }

  private unknownMethod(scope: OperationSpec['scope'], method: string, at: number): never {
    const end = at + method.length;
    if (LEFT_TO_SHELL[scope].has(method)) this.fail('leftToShell', at, end);
    return this.fail('unsupportedMethod', at, end);
  }

  /** The calls after the method, each checked against what may follow it. */
  private chain(
    statement: ScriptStatement,
    spec: OperationSpec,
  ): { start: number; end: number } | undefined {
    const seen = new Set<ChainMethod>();
    let ended = false;
    let sortCall: { start: number; end: number } | undefined;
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
      const nameEnd = this.pos;
      if (!isChainMethod(name)) {
        this.fail(
          LEFT_TO_SHELL.chain.has(name) ? 'leftToShell' : 'unsupportedMethod',
          nameStart,
          nameEnd,
        );
      }
      if (seen.has(name)) this.fail('duplicateMethod', nameStart, nameEnd);
      if (ended || !(spec.chain ?? []).includes(name)) this.fail('notInChain', nameStart, nameEnd);
      seen.add(name);
      this.chainCall(statement, name, nameStart, nameEnd);
      const chained = CHAIN_METHODS[name];
      if (chained.role === 'ending' || chained.role === 'explain') ended = true;
      if (name === 'sort') sortCall = { start: callStart, end: this.pos };
      statement.end = this.pos;
    }
    return sortCall;
  }

  private chainCall(
    statement: ScriptStatement,
    name: ChainMethod,
    nameStart: number,
    nameEnd: number,
  ): void {
    const spec = CHAIN_METHODS[name];
    const values = this.callArguments(spec.args, nameStart);
    if ('hint' in spec) this.hint(statement, spec.hint, nameStart, nameEnd);
    switch (spec.role) {
      case 'option': {
        const optionArgs: readonly ArgumentSpec[] = spec.args;
        if (values.length === 0 && 'impliedTrue' in spec) {
          // returnKey() is returnKey(true); noCursorTimeout() sets its option with no argument.
          const [first] = optionArgs;
          const option = 'sets' in spec ? spec.sets[0] : first && 'option' in first && first.option;
          if (option) {
            const value = { value: TRUE, text: '', start: nameStart, end: this.pos };
            this.setOption(statement, option, value, nameStart, nameEnd);
          }
          return;
        }
        values.forEach((value, i) => {
          const arg = optionArgs[i];
          if (arg && 'option' in arg) {
            this.setOption(statement, arg.option, value, nameStart, nameEnd);
          }
        });
        return;
      }
      case 'ending':
        if (name === 'toArray') return;
        if (name === 'count') {
          const applySkipLimit = values[0]?.value;
          statement.ending =
            applySkipLimit?.type === 'boolean' && applySkipLimit.value ? 'size' : 'count';
          return;
        }
        statement.ending = name === 'size' ? 'size' : 'itcount';
        return;
      case 'explain':
        if (statement.explain) this.fail('duplicateMethod', nameStart, nameEnd);
        statement.explain = verbosityOf(values[0]?.value);
        return;
      case 'nothing':
        return;
    }
  }

  /** The method's own arguments, each kept under its name or as an option. */
  private methodArguments(
    statement: ScriptStatement,
    specs: readonly ArgumentSpec[],
    nameStart: number,
  ): void {
    const fieldsBefore: number[] = [];
    const values = this.callArguments(specs, nameStart, fieldsBefore);
    values.forEach((value, i) => {
      const spec = specs[i];
      if (!spec) return;
      if ('options' in spec) {
        if (value.value.type === 'document') {
          this.optionsDocument(statement, spec.options, fieldsBefore[i] ?? 0, fieldsBefore[i + 1]);
        } else if (spec.shorthand && fitsKind(spec.shorthand.kind, value.value)) {
          this.setOption(statement, spec.shorthand.option, value, value.start, value.end);
        } else {
          this.fail('expectedDocument', value.start, value.end);
        }
      } else if ('option' in spec) {
        this.setOption(statement, spec.option, value, value.start, value.end);
      } else {
        statement.args[spec.name] = value;
      }
    });
  }

  /** Each field of an options document, checked against the options the method takes. */
  private optionsDocument(
    statement: ScriptStatement,
    options: Readonly<Record<string, ValueKind>>,
    fieldsFrom: number,
    fieldsTo: number | undefined,
  ): void {
    // The parser records the fields of each outermost document; these are the options'.
    for (const field of this.topFields.slice(fieldsFrom, fieldsTo)) {
      const kind = Object.hasOwn(options, field.key) ? options[field.key] : undefined;
      if (kind === undefined) this.fail('invalidOption', field.keyStart, field.keyEnd);
      const value: ScriptValue = {
        value: field.value,
        text: this.text.slice(field.valueStart, field.valueEnd),
        start: field.valueStart,
        end: field.valueEnd,
      };
      if (!fitsKind(kind, field.value)) this.fail('invalidOptionValue', value.start, value.end);
      if (kind === 'sort') this.checkSort(value);
      this.setOption(statement, field.key, value, field.keyStart, field.keyEnd);
    }
  }

  /** Sets an option once; a second time is an error where it is named again. */
  private setOption(
    statement: ScriptStatement,
    name: string,
    value: ScriptValue,
    nameStart: number,
    nameEnd: number,
  ): void {
    if (statement.options[name]) this.fail('duplicateMethod', nameStart, nameEnd);
    statement.options[name] = value;
  }

  private hint(statement: ScriptStatement, code: ScriptHintCode, start: number, end: number): void {
    statement.hints.push({ code, offset: start, length: end - start });
  }

  private checkSort(value: ScriptValue): void {
    const sort = parseQuerySort(value.text);
    if (!sort.ok) {
      const at = value.start + sort.error.offset;
      this.fail(sort.error.code, at, at + sort.error.length);
    }
  }

  /**
   * A call's arguments, `(…)` with `pos` before the parenthesis, each
   * checked against its spec. `fieldsBefore` gets, per argument, how many
   * outermost fields the parser had recorded before it.
   */
  private callArguments(
    specs: readonly ArgumentSpec[],
    nameStart: number,
    fieldsBefore: number[] = [],
  ): ScriptValue[] {
    this.skipSpace();
    this.expectMore();
    if (this.peek() !== '(') this.fail('unexpectedToken', this.pos);
    this.pos += 1;
    const values: ScriptValue[] = [];
    let count = 0;
    this.skipSpace();
    while (this.peek() !== ')') {
      this.expectMore();
      const spec = specs[count];
      const start = this.pos;
      fieldsBefore.push(this.topFields.length);
      const value = this.argumentValue(spec);
      const scriptValue = { value, text: this.text.slice(start, this.pos), start, end: this.pos };
      if (spec) this.checkArgument(spec, scriptValue);
      values.push(scriptValue);
      count += 1;
      if (!this.separator(')')) break;
    }
    this.pos += 1; // )
    const required = specs.filter((spec) => !spec.optional).length;
    if (count > specs.length || count < required)
      this.fail('invalidArguments', nameStart, this.pos);
    return values;
  }

  /** One argument; a pipeline is read stage by stage, so a stage that is wrong is marked. */
  private argumentValue(spec: ArgumentSpec | undefined): BsonValue {
    if (spec && 'kind' in spec && spec.kind === 'pipeline' && this.peek() === '[') {
      const { stages } = this.pipelineStages();
      return { type: 'array', items: stages.map((stage) => stage.document) };
    }
    return this.value();
  }

  private checkArgument(spec: ArgumentSpec, value: ScriptValue): void {
    if ('options' in spec) return; // checked field by field once read
    if (!fitsKind(spec.kind, value.value)) this.fail(kindError(spec.kind), value.start, value.end);
    if (spec.kind === 'sort') this.checkSort(value);
  }

  /**
   * After `db`: the collection and the method called on it, or a method of
   * the database itself (`db.stats()`).
   */
  private target(): {
    scope: OperationSpec['scope'];
    method: string;
    methodStart: number;
    collection?: ScriptCollection;
  } {
    this.skipSpace();
    this.expectMore();
    if (this.peek() === '[') {
      this.pos += 1;
      this.skipSpace();
      const collection = this.collectionString();
      this.skipSpace();
      this.expectMore();
      if (this.peek() !== ']') this.fail('unexpectedToken', this.pos);
      this.pos += 1;
      return { scope: 'collection', collection, ...this.nextMethod() };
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
      const collection = this.collectionString();
      this.skipSpace();
      this.expectMore();
      if (this.peek() !== ')') this.fail('invalidArguments', start, this.pos + 1);
      this.pos += 1;
      return { scope: 'collection', collection, ...this.nextMethod() };
    }
    // db.a.b.find(…): every name before the one called is part of the collection's name.
    const segments = [first];
    let end = start + first.length;
    for (;;) {
      if (this.peek() === '(') {
        const method = segments.pop() ?? '';
        const methodStart = end - method.length;
        if (segments.length === 0) return { scope: 'database', method, methodStart };
        const name = segments.join('.');
        return {
          scope: 'collection',
          method,
          methodStart,
          collection: { name, offset: start, length: name.length },
        };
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

  private collectionString(): ScriptCollection {
    const start = this.pos;
    const quote = this.peek();
    if (quote !== '"' && quote !== "'") this.fail('invalidArguments', start);
    const name = this.string();
    return { name, offset: start, length: this.pos - start };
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
}

/** A find statement as Fields mode holds it. */
function findQuery(
  statement: ScriptStatement,
  sortCall: { start: number; end: number } | undefined,
): QueryScript {
  const { args, options } = statement;
  return {
    filter: args.filter?.text ?? '',
    projection: options['projection']?.text ?? '',
    sort: options['sort']?.text ?? '',
    skip: countOption(options['skip']),
    limit: countOption(options['limit']),
    start: statement.start,
    end: statement.end,
    ...(statement.collection && { collection: statement.collection }),
    ...(sortCall && { sortCall }),
  };
}

/**
 * Whether a statement is a find that Fields mode could hold: no options
 * beyond projection, sort, skip and limit, no ending, no explain. These
 * are shown page by page, sorted by header clicks and edited in place.
 */
export function isPlainFind(statement: ScriptStatement): boolean {
  return (
    statement.operation === 'find' &&
    !statement.ending &&
    !statement.explain &&
    Object.keys(statement.options).every((name) => PLAIN_FIND_OPTIONS.has(name))
  );
}

function tooLong(text: string): QuerySyntaxError | undefined {
  return text.length > QUERY_TEXT_MAX_LENGTH
    ? {
        code: 'tooLong',
        offset: QUERY_TEXT_MAX_LENGTH,
        length: text.length - QUERY_TEXT_MAX_LENGTH,
      }
    : undefined;
}

function parseWith<T>(
  text: string,
  options: QueryParseOptions,
  read: (parser: ScriptParser) => T,
): QueryParseResult<T> {
  const long = tooLong(text);
  if (long) return { ok: false, error: long };
  try {
    return { ok: true, value: read(new ScriptParser(text, options.now ?? Date.now)) };
  } catch (error: unknown) {
    if (error instanceof ParseFailure) return { ok: false, error: error.detail };
    throw error;
  }
}

/** Reads one statement of any method; main reads each statement sent to it with this. */
export function parseScriptStatement(
  text: string,
  options: QueryParseOptions = {},
): QueryParseResult<ScriptStatement> {
  return parseWith(text, options, (parser) => {
    return parser.single() ?? parser.fail('unexpectedEnd', text.length);
  });
}

/** Reads a Script-mode find. Empty text is the whole collection; other methods are refused. */
export function parseQueryScript(
  text: string,
  options: QueryParseOptions = {},
): QueryParseResult<QueryScript> {
  return parseWith(text, options, (parser) => {
    const statement = parser.single();
    if (!statement) {
      return { filter: '', projection: '', sort: '', skip: 0, limit: 0, start: 0, end: 0 };
    }
    return (
      statement.query ??
      parser.fail('unsupportedMethod', statement.method.start, statement.method.end)
    );
  });
}

/** Reads a script that may hold several statements. */
export function parseQueryScripts(text: string, options: QueryParseOptions = {}): ScriptStatements {
  const long = tooLong(text);
  if (long) return { statements: [], errors: [long] };
  return new ScriptParser(text, options.now ?? Date.now).statements();
}

/**
 * The statements to run for a selection in the script: those it touches,
 * or with only a cursor, the statement the cursor is in (on a line between
 * statements, the one above it, else the first below).
 */
export function statementsAt<T extends { start: number; end: number }>(
  statements: T[],
  selection: { start: number; end: number },
): T[] {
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
function statementEnd(statement: { end: number }): number {
  return statement.end + 1;
}

/** Collection names written `db.name`; others use `db.getCollection("…")`. */
const BARE_COLLECTION = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

/** The Script-mode text for a query typed in Fields mode. */
/** A collection as a script names it: `db.orders`, or `db.getCollection("odd name")`. */
export function scriptCollectionText(collection: string): string {
  return BARE_COLLECTION.test(collection)
    ? `db.${collection}`
    : `db.getCollection(${JSON.stringify(collection)})`;
}

export function queryScriptText(query: Query, collection: string): string {
  const target = scriptCollectionText(collection);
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
 * removed for no sort. Undefined when the script does not parse, or when
 * its sort is written in find's options document, which is left as typed.
 */
export function withScriptSort(text: string, sort: Sort): string | undefined {
  const parsed = parseQueryScript(text);
  if (!parsed.ok) return undefined;
  const { sortCall, end } = parsed.value;
  if (!sortCall && parsed.value.sort) return undefined;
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
