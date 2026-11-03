// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * Turns any value user code produces into text for the output, inside
 * QuickJS. An object or array that fits on one line is shown on one line;
 * others are indented. Cycles, depth, entries and length are bounded, so a huge or
 * cyclic value cannot stall the shell: past the length limit the text stops
 * and is marked as cut short. Getters may run user code; one that throws
 * shows as a marker instead of failing the whole value.
 */

import { SHOW, isBsonClassValue } from './bson';
import { SHELL_TEXT, isShellObject } from './shell-text';

/** Objects nested deeper than this show as `[Object]` or `[Array]`. */
const MAX_DEPTH = 6;
/** Entries shown per object or array; the rest are counted. */
const MAX_ENTRIES = 100;
/** The widest an object or array may be to stay on one line. */
const LINE_WIDTH = 72;
export const CUT_SHORT = '… (cut short)';
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/** The length limit for a value nested in a BSON value (a DBRef's id, a Code's scope). */
const NESTED_LIMIT = 10_000;
const GETTER_FAILED = Symbol('getter failed');

class BudgetExceeded extends Error {}

class Writer {
  private readonly parts: string[] = [];
  private length = 0;

  constructor(private readonly limit: number) {}

  write(text: string): void {
    if (this.length + text.length > this.limit) {
      this.parts.push(text.slice(0, this.limit - this.length));
      this.length = this.limit;
      throw new BudgetExceeded();
    }
    this.parts.push(text);
    this.length += text.length;
  }

  text(): string {
    return this.parts.join('');
  }
}

function showNested(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : inspect(value, NESTED_LIMIT);
}

function functionText(value: (...args: never[]) => unknown): string {
  const source = Function.prototype.toString.call(value);
  if (source.startsWith('class')) return `[class ${value.name || '(anonymous)'}]`;
  return value.name ? `[Function: ${value.name}]` : '[Function (anonymous)]';
}

function scalarText(value: unknown, quoteStrings: boolean): string | undefined {
  switch (typeof value) {
    case 'string':
      return quoteStrings ? JSON.stringify(value) : value;
    case 'number':
      return Object.is(value, -0) ? '-0' : String(value);
    case 'bigint':
      return `${value}n`;
    case 'boolean':
    case 'undefined':
      return String(value);
    case 'symbol':
      return value === GETTER_FAILED ? '[Getter threw]' : value.toString();
    case 'function':
      return functionText(value as (...args: never[]) => unknown);
    default:
      if (value === null) return 'null';
      if (isBsonClassValue(value)) return value[SHOW](showNested);
      if (isShellObject(value)) return value[SHELL_TEXT]();
      if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? 'Invalid Date' : `ISODate("${value.toISOString()}")`;
      }
      if (value instanceof RegExp) return String(value);
      if (value instanceof Error) return `${value.name}: ${value.message}`;
      return undefined;
  }
}

function readProperty(object: object, key: string): unknown {
  try {
    return (object as Record<string, unknown>)[key];
  } catch {
    return GETTER_FAILED;
  }
}

interface Container {
  open: string;
  close: string;
  /** Keys are undefined for arrays and sets. */
  entries: Array<[string | undefined, unknown]>;
  more: number;
}

function containerOf(object: object): Container {
  let all: Array<[string | undefined, unknown]>;
  let open = '{';
  let close = '}';
  if (Array.isArray(object)) {
    [open, close] = ['[', ']'];
    const length = Math.min(object.length, MAX_ENTRIES);
    all = Array.from({ length }, (_, index) => [undefined, readProperty(object, String(index))]);
    return { open, close, entries: all, more: object.length - length };
  }
  if (object instanceof Map) {
    open = 'Map {';
    all = [...object.entries()].map(([key, item]) => [String(key), item]);
  } else if (object instanceof Set) {
    open = 'Set {';
    all = [...object.values()].map((item) => [undefined, item]);
  } else {
    all = Object.keys(object).map((key) => [key, readProperty(object, key)]);
  }
  return { open, close, entries: all.slice(0, MAX_ENTRIES), more: all.length - MAX_ENTRIES };
}

function render(
  value: unknown,
  depth: number,
  indent: string,
  seen: Set<object>,
  out: Writer,
  inline = false,
): void {
  const scalar = scalarText(value, depth > 0);
  if (scalar !== undefined) return out.write(scalar);
  const object = value as object;
  if (seen.has(object)) return out.write('[Circular]');
  if (depth >= MAX_DEPTH) return out.write(Array.isArray(object) ? '[Array]' : '[Object]');

  const container = containerOf(object);
  if (container.entries.length === 0 && container.more <= 0) {
    return out.write(container.open.endsWith('{') ? `${container.open}}` : '[]');
  }
  if (!inline) {
    // One line if it fits: rendering stops as soon as it is too wide.
    const probe = new Writer(Math.max(LINE_WIDTH - indent.length, 0));
    try {
      render(value, depth, indent, seen, probe, true);
      return out.write(probe.text());
    } catch (error: unknown) {
      if (!(error instanceof BudgetExceeded)) throw error;
    }
  }
  const inner = `${indent}  `;
  seen.add(object);
  try {
    out.write(container.open);
    container.entries.forEach(([key, item], index) => {
      out.write(index === 0 ? '' : ',');
      out.write(inline ? ' ' : `\n${inner}`);
      if (key !== undefined) out.write(`${IDENTIFIER.test(key) ? key : JSON.stringify(key)}: `);
      render(item, depth + 1, inner, seen, out, inline);
    });
    if (container.more > 0)
      out.write(inline ? `, … ${container.more} more` : `,\n${inner}… ${container.more} more`);
    out.write(inline ? ` ${container.close}` : `\n${indent}${container.close}`);
  } finally {
    seen.delete(object);
  }
}

/**
 * The text for a value, at most `limit` characters before the cut-short
 * marker. Strings at the top level are shown as they are.
 */
export function inspect(value: unknown, limit: number): string {
  const out = new Writer(limit);
  try {
    render(value, 0, '', new Set(), out);
    return out.text();
  } catch (error: unknown) {
    if (error instanceof BudgetExceeded) return `${out.text()}${CUT_SHORT}`;
    throw error;
  }
}
