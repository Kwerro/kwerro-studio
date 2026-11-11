// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonValue } from './value';

/**
 * Canonical Extended JSON spells out every type; relaxed shows numbers and
 * recent dates as plain JSON where that loses nothing a reader needs.
 */
export type EJsonMode = 'canonical' | 'relaxed';

export type JsonTokenKind = 'key' | 'string' | 'number' | 'literal' | 'punctuation';
export interface JsonToken {
  kind: JsonTokenKind;
  text: string;
}
/** One line of pretty-printed JSON: its nesting depth and its tokens. */
export interface JsonLine {
  depth: number;
  tokens: JsonToken[];
  /**
   * The field or item of the value that this line opens or closes, as a
   * path from the top (`[]` for the value itself). Absent on lines inside a
   * type wrapper such as `$code`/`$scope`, which are not fields.
   */
  path?: (string | number)[];
}

type Node =
  | { kind: 'object'; entries: [string, Node][]; inline: boolean; fields?: true }
  | { kind: 'array'; items: Node[] }
  | { kind: 'string' | 'number' | 'literal'; text: string };

const string = (text: string): Node => ({ kind: 'string', text: JSON.stringify(text) });
const number = (text: string): Node => ({ kind: 'number', text });
/** A type wrapper, printed on one line: `{ "$oid": "…" }`. */
const wrap = (entries: [string, Node][]): Node => ({ kind: 'object', entries, inline: true });

export const MAX_SAFE = 2n ** 53n - 1n;
/** Relaxed EJSON shows dates as ISO strings only from 1970 through 9999. */
export const MAX_RELAXED_DATE_MS = 253_402_300_799_999;

function isFinite(text: string): boolean {
  return text !== 'NaN' && text !== 'Infinity' && text !== '-Infinity';
}

function toNode(value: BsonValue, mode: EJsonMode): Node {
  const relaxed = mode === 'relaxed';
  switch (value.type) {
    case 'document':
      return {
        kind: 'object',
        entries: value.fields.map(([key, field]) => [key, toNode(field, mode)]),
        inline: false,
        fields: true,
      };
    case 'array':
      return { kind: 'array', items: value.items.map((item) => toNode(item, mode)) };
    case 'string':
      return string(value.value);
    case 'boolean':
      return { kind: 'literal', text: String(value.value) };
    case 'null':
      return { kind: 'literal', text: 'null' };
    case 'undefined':
      return wrap([['$undefined', { kind: 'literal', text: 'true' }]]);
    case 'objectId':
      return wrap([['$oid', string(value.hex)]]);
    case 'int32':
      return relaxed ? number(value.value) : wrap([['$numberInt', string(value.value)]]);
    case 'int64': {
      const big = BigInt(value.value);
      const safe = big <= MAX_SAFE && big >= -MAX_SAFE;
      return relaxed && safe ? number(value.value) : wrap([['$numberLong', string(value.value)]]);
    }
    case 'double':
      return relaxed && isFinite(value.value)
        ? number(value.value)
        : wrap([['$numberDouble', string(value.value)]]);
    case 'decimal128':
      return wrap([['$numberDecimal', string(value.value)]]);
    case 'date': {
      const ms = Number(value.ms);
      if (relaxed && ms >= 0 && ms <= MAX_RELAXED_DATE_MS) {
        return wrap([['$date', string(new Date(ms).toISOString())]]);
      }
      return wrap([['$date', wrap([['$numberLong', string(value.ms)]])]]);
    }
    case 'binary':
      return wrap([
        [
          '$binary',
          wrap([
            ['base64', string(value.base64)],
            ['subType', string(value.subType)],
          ]),
        ],
      ]);
    case 'regex':
      return wrap([
        [
          '$regularExpression',
          wrap([
            ['pattern', string(value.pattern)],
            ['options', string(value.options)],
          ]),
        ],
      ]);
    case 'timestamp':
      return wrap([
        [
          '$timestamp',
          wrap([
            ['t', number(String(value.t))],
            ['i', number(String(value.i))],
          ]),
        ],
      ]);
    case 'minKey':
      return wrap([['$minKey', number('1')]]);
    case 'maxKey':
      return wrap([['$maxKey', number('1')]]);
    case 'symbol':
      return wrap([['$symbol', string(value.value)]]);
    case 'code':
      return value.scope
        ? {
            kind: 'object',
            entries: [
              ['$code', string(value.code)],
              ['$scope', toNode(value.scope, mode)],
            ],
            inline: false,
          }
        : wrap([['$code', string(value.code)]]);
    case 'dbPointer':
      return {
        kind: 'object',
        entries: [
          [
            '$dbPointer',
            {
              kind: 'object',
              entries: [
                ['$ref', string(value.ref)],
                ['$id', toNode(value.id, mode)],
              ],
              inline: true,
            },
          ],
        ],
        inline: true,
      };
  }
}

const punct = (text: string): JsonToken => ({ kind: 'punctuation', text });

function inlineTokens(node: Node): JsonToken[] {
  if (node.kind === 'object') {
    if (node.entries.length === 0) return [punct('{}')];
    const tokens: JsonToken[] = [punct('{ ')];
    node.entries.forEach(([key, child], index) => {
      if (index > 0) tokens.push(punct(', '));
      tokens.push({ kind: 'key', text: JSON.stringify(key) }, punct(': '), ...inlineTokens(child));
    });
    tokens.push(punct(' }'));
    return tokens;
  }
  if (node.kind === 'array') {
    const tokens: JsonToken[] = [punct('[')];
    node.items.forEach((child, index) => {
      if (index > 0) tokens.push(punct(', '));
      tokens.push(...inlineTokens(child));
    });
    tokens.push(punct(']'));
    return tokens;
  }
  return [{ kind: node.kind, text: node.text }];
}

/**
 * Pretty-prints a value as Extended JSON, one entry per line, ready for a
 * virtualized view. Type wrappers stay on one line so `_id` reads as
 * `"_id": { "$oid": "…" }`.
 */
export function toJsonLines(value: BsonValue, mode: EJsonMode): JsonLine[] {
  const lines: JsonLine[] = [];

  type Path = JsonLine['path'];
  const line = (depth: number, tokens: JsonToken[], path: Path): JsonLine =>
    path ? { depth, tokens, path } : { depth, tokens };

  const emit = (
    node: Node,
    depth: number,
    prefix: JsonToken[],
    last: boolean,
    path: Path,
  ): void => {
    const suffix = last ? [] : [punct(',')];
    const multiline =
      (node.kind === 'object' && !node.inline && node.entries.length > 0) ||
      (node.kind === 'array' && node.items.length > 0);
    if (!multiline) {
      lines.push(line(depth, [...prefix, ...inlineTokens(node), ...suffix], path));
      return;
    }
    const isObject = node.kind === 'object';
    lines.push(line(depth, [...prefix, punct(isObject ? '{' : '[')], path));
    if (node.kind === 'object') {
      node.entries.forEach(([key, child], index) =>
        emit(
          child,
          depth + 1,
          [{ kind: 'key', text: JSON.stringify(key) }, punct(': ')],
          index === node.entries.length - 1,
          path && node.fields ? [...path, key] : undefined,
        ),
      );
    } else if (node.kind === 'array') {
      node.items.forEach((child, index) =>
        emit(child, depth + 1, [], index === node.items.length - 1, path && [...path, index]),
      );
    }
    lines.push(line(depth, [punct(isObject ? '}' : ']'), ...suffix], path));
  };

  emit(toNode(value, mode), 0, [], true, []);
  return lines;
}

/** The lines as plain text, e.g. for copying. */
export function linesToText(lines: JsonLine[], indent = '  '): string {
  return lines
    .map(({ depth, tokens }) => indent.repeat(depth) + tokens.map((t) => t.text).join(''))
    .join('\n');
}
