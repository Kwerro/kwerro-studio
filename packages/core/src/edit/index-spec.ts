// SPDX-License-Identifier: GPL-3.0-or-later

import {
  MAX_INDEX_KEYS,
  MAX_TTL_SECONDS,
  type IndexKey,
  type IndexKeyKind,
  type IndexSpec,
} from '@burrowly/shared';
import { parseQueryDocument } from '../query/parse';
import { scriptCollectionText } from '../query/script';

/*
 * An index as the index dialog builds it: keys, each a field and a kind, and
 * options, where documents (a partial filter, a collation, a wildcard
 * projection, text weights) are typed as literal text in the query grammar.
 * The checks here catch what is wrong for every server, so the dialog can say
 * so as you type and main can refuse it before anything is sent; finer rules
 * (what a time-series or sharded collection allows) are left to the server.
 */

export const indexSpecProblems = [
  'noKeys',
  'tooManyKeys',
  'emptyField',
  'dollarField',
  'duplicateField',
  'manyHashed',
  'hashedUnique',
  'wildcardKind',
  'wildcardUnique',
  'wildcardProjectionOnly',
  'ttlCompound',
  'ttlKind',
  'ttlRange',
  'sparsePartial',
  'idOptions',
  'weightsWithoutText',
  'languageWithoutText',
  'invalidDocument',
] as const;
export type IndexSpecProblemCode = (typeof indexSpecProblems)[number];

export interface IndexSpecProblem {
  problem: IndexSpecProblemCode;
  /** The key (by position) or option it is about. */
  key?: number;
  option?: 'partialFilterExpression' | 'collation' | 'wildcardProjection' | 'weights';
}

const isWildcard = (field: string): boolean => field === '$**' || field.endsWith('.$**');

/** Each part of a dotted path is a name: none empty, none starting with `$` (but a wildcard's last). */
function fieldProblem(field: string): IndexSpecProblemCode | undefined {
  if (field.trim() === '') return 'emptyField';
  const parts = field.split('.');
  if (parts.some((part) => part === '')) return 'emptyField';
  const last = parts.length - 1;
  if (parts.some((part, index) => part.startsWith('$') && !(index === last && part === '$**'))) {
    return 'dollarField';
  }
  return undefined;
}

const DOCUMENT_OPTIONS = [
  'partialFilterExpression',
  'collation',
  'wildcardProjection',
  'weights',
] as const;

/** What is wrong with an index for every server; empty when nothing is. */
export function checkIndexSpec(spec: IndexSpec): IndexSpecProblem[] {
  const problems: IndexSpecProblem[] = [];
  const { keys } = spec;
  if (keys.length === 0) problems.push({ problem: 'noKeys' });
  if (keys.length > MAX_INDEX_KEYS) problems.push({ problem: 'tooManyKeys' });
  const seen = new Set<string>();
  keys.forEach(({ field, kind }, key) => {
    const fault = fieldProblem(field);
    if (fault) problems.push({ problem: fault, key });
    if (seen.has(field)) problems.push({ problem: 'duplicateField', key });
    seen.add(field);
    if (isWildcard(field) && kind !== '1' && kind !== '-1') {
      problems.push({ problem: 'wildcardKind', key });
    }
  });
  const hashed = keys.filter(({ kind }) => kind === 'hashed').length;
  const text = keys.some(({ kind }) => kind === 'text');
  const wildcard = keys.some(({ field }) => isWildcard(field));
  if (hashed > 1) problems.push({ problem: 'manyHashed' });
  if (spec.unique && hashed > 0) problems.push({ problem: 'hashedUnique' });
  if (spec.unique && wildcard) problems.push({ problem: 'wildcardUnique' });
  if (spec.wildcardProjection?.trim() && !keys.some(({ field }) => field === '$**')) {
    problems.push({ problem: 'wildcardProjectionOnly', option: 'wildcardProjection' });
  }
  if (spec.expireAfterSeconds !== undefined) {
    const [only] = keys;
    if (keys.length !== 1) problems.push({ problem: 'ttlCompound' });
    else if (only && ((only.kind !== '1' && only.kind !== '-1') || isWildcard(only.field))) {
      problems.push({ problem: 'ttlKind' });
    }
    if (
      !Number.isInteger(spec.expireAfterSeconds) ||
      spec.expireAfterSeconds < 0 ||
      spec.expireAfterSeconds > MAX_TTL_SECONDS
    ) {
      problems.push({ problem: 'ttlRange' });
    }
  }
  if (spec.sparse && spec.partialFilterExpression?.trim()) {
    problems.push({ problem: 'sparsePartial' });
  }
  if (
    keys.length === 1 &&
    keys[0]?.field === '_id' &&
    (spec.unique || spec.sparse || spec.hidden)
  ) {
    problems.push({ problem: 'idOptions' });
  }
  if (spec.weights?.trim() && !text)
    problems.push({ problem: 'weightsWithoutText', option: 'weights' });
  if (spec.defaultLanguage?.trim() && !text) problems.push({ problem: 'languageWithoutText' });
  for (const option of DOCUMENT_OPTIONS) {
    const value = spec[option]?.trim();
    if (value && !parseQueryDocument(value).ok)
      problems.push({ problem: 'invalidDocument', option });
  }
  return problems;
}

/** A key's value as the server takes it: a number for a direction, else the kind's name. */
export function indexKeyValue(kind: IndexKeyKind): number | string {
  return kind === '1' ? 1 : kind === '-1' ? -1 : kind;
}

/** The name the server gives an index without one: `a_1_b_-1`, `body_text`. */
export function defaultIndexName(keys: readonly IndexKey[]): string {
  return keys.map(({ field, kind }) => `${field}_${String(indexKeyValue(kind))}`).join('_');
}

function keyText(field: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(field) ? field : JSON.stringify(field);
}

/** The index as Script mode writes it: `db.orders.createIndex({ a: 1 }, { unique: true })`. */
export function indexScriptText(collection: string, spec: IndexSpec): string {
  const keys = spec.keys
    .map(({ field, kind }) => {
      const value = indexKeyValue(kind);
      return `${keyText(field)}: ${typeof value === 'number' ? value : JSON.stringify(value)}`;
    })
    .join(', ');
  const options: string[] = [];
  if (spec.name?.trim()) options.push(`name: ${JSON.stringify(spec.name.trim())}`);
  if (spec.unique) options.push('unique: true');
  if (spec.sparse) options.push('sparse: true');
  if (spec.hidden) options.push('hidden: true');
  if (spec.expireAfterSeconds !== undefined) {
    options.push(`expireAfterSeconds: ${spec.expireAfterSeconds}`);
  }
  for (const option of DOCUMENT_OPTIONS) {
    const value = spec[option]?.trim();
    if (value) options.push(`${option}: ${value}`);
  }
  if (spec.defaultLanguage?.trim()) {
    options.push(`default_language: ${JSON.stringify(spec.defaultLanguage.trim())}`);
  }
  const target = scriptCollectionText(collection);
  return options.length > 0
    ? `${target}.createIndex({ ${keys} }, { ${options.join(', ')} })`
    : `${target}.createIndex({ ${keys} })`;
}
