// SPDX-License-Identifier: GPL-3.0-or-later

import {
  expressionOperators,
  keyText,
  stageOperators,
  type PipelineCompletionSpot,
  type CompletionSpot,
  type StageCompletionSpot,
} from '@burrowly/core';
import { fieldTypes, type FieldType, type SchemaField } from '@burrowly/shared';
import { t, type MessageKey } from '../i18n';
import type { CompletionSource } from './completion-registry';

export type CompletionItemKind =
  'field' | 'operator' | 'helper' | 'constant' | 'method' | 'collection' | 'statement' | 'type';

/** A suggestion, independent of the editor that shows it. */
export interface CompletionItem {
  label: string;
  kind: CompletionItemKind;
  /** Text to insert; a snippet (with `$1` tab stops) when `snippet` is set. */
  insertText: string;
  snippet?: boolean;
  detail?: string;
  documentation?: string;
  /** Offered first, e.g. the helper matching the field's type. */
  preselect?: boolean;
  /** Orders the list; lower first. */
  sortText?: string;
}

/** Escapes text for a snippet, where `$`, `}` and `\` have meanings. */
const literal = (text: string): string => text.replace(/[$}\\]/g, '\\$&');

const TOP_OPERATORS: [string, string][] = [
  ['$and', '[{ $0 }]'],
  ['$or', '[{ $0 }]'],
  ['$nor', '[{ $0 }]'],
  ['$expr', '{ $0 }'],
  ['$where', '"$0"'],
  ['$text', '{ \\$search: "$0" }'],
  ['$jsonSchema', '{ $0 }'],
  ['$comment', '"$0"'],
];

const FIELD_OPERATORS: [string, string][] = [
  ['$eq', '$0'],
  ['$ne', '$0'],
  ['$gt', '$0'],
  ['$gte', '$0'],
  ['$lt', '$0'],
  ['$lte', '$0'],
  ['$in', '[$0]'],
  ['$nin', '[$0]'],
  ['$exists', '${1:true}'],
  ['$type', '"$0"'],
  ['$regex', '/$0/'],
  ['$options', '"$0"'],
  ['$elemMatch', '{ $0 }'],
  ['$size', '$0'],
  ['$all', '[$0]'],
  ['$not', '{ $0 }'],
  ['$mod', '[$1, $2]'],
];

const PROJECTION_OPERATORS: [string, string][] = [
  ['$slice', '$0'],
  ['$elemMatch', '{ $0 }'],
];

const HELPERS: { name: string; label: string; snippet: string; doc: MessageKey }[] = [
  {
    name: 'ObjectId',
    label: 'ObjectId',
    snippet: 'ObjectId("$1")',
    doc: 'completion.helper.ObjectId',
  },
  { name: 'ISODate', label: 'ISODate', snippet: 'ISODate("$1")', doc: 'completion.helper.ISODate' },
  { name: 'Date', label: 'new Date', snippet: 'new Date("$1")', doc: 'completion.helper.Date' },
  {
    name: 'NumberInt',
    label: 'NumberInt',
    snippet: 'NumberInt($1)',
    doc: 'completion.helper.NumberInt',
  },
  {
    name: 'NumberLong',
    label: 'NumberLong',
    snippet: 'NumberLong("$1")',
    doc: 'completion.helper.NumberLong',
  },
  {
    name: 'NumberDecimal',
    label: 'NumberDecimal',
    snippet: 'NumberDecimal("$1")',
    doc: 'completion.helper.NumberDecimal',
  },
  { name: 'Double', label: 'Double', snippet: 'Double($1)', doc: 'completion.helper.Double' },
  { name: 'UUID', label: 'UUID', snippet: 'UUID("$1")', doc: 'completion.helper.UUID' },
  {
    name: 'BinData',
    label: 'BinData',
    snippet: 'BinData(${1:0}, "$2")',
    doc: 'completion.helper.BinData',
  },
  {
    name: 'HexData',
    label: 'HexData',
    snippet: 'HexData(${1:0}, "$2")',
    doc: 'completion.helper.HexData',
  },
  {
    name: 'Timestamp',
    label: 'Timestamp',
    snippet: 'Timestamp(${1:0}, ${2:0})',
    doc: 'completion.helper.Timestamp',
  },
  {
    name: 'RegExp',
    label: 'RegExp',
    snippet: 'RegExp("$1", "$2")',
    doc: 'completion.helper.RegExp',
  },
  { name: 'MinKey', label: 'MinKey', snippet: 'MinKey()', doc: 'completion.helper.MinKey' },
  { name: 'MaxKey', label: 'MaxKey', snippet: 'MaxKey()', doc: 'completion.helper.MaxKey' },
  { name: 'Code', label: 'Code', snippet: 'Code("$1")', doc: 'completion.helper.Code' },
];

/** The helper that writes a value of a field's usual type. */
const HELPER_FOR_TYPE: Partial<Record<FieldType, string>> = {
  objectId: 'ObjectId',
  date: 'ISODate',
  long: 'NumberLong',
  decimal: 'NumberDecimal',
  int: 'NumberInt',
  double: 'Double',
  binData: 'UUID',
  timestamp: 'Timestamp',
  regex: 'RegExp',
};

const METHOD_SNIPPETS: Record<string, string> = {
  find: 'find({ $0 })',
  sort: 'sort({ $0 })',
  projection: 'projection({ $0 })',
  skip: 'skip($0)',
  limit: 'limit($0)',
};

const BARE_COLLECTION = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

function operatorItems(operators: [string, string][], quoted: boolean): CompletionItem[] {
  return operators.map(([name, value], index) => ({
    label: name,
    kind: 'operator',
    insertText: quoted ? name : `${literal(name)}: ${value}`,
    snippet: !quoted,
    documentation: t(`completion.op.${name}` as MessageKey),
    sortText: `1${String(index).padStart(2, '0')}`,
  }));
}

function fieldDetail(field: SchemaField, sampled: number): string {
  if (field.types.length === 0) return t('completion.fieldFromStage');
  const types = field.types.map((entry) => entry.type).join(' | ');
  if (sampled === 0) return t('completion.fieldOnPage', { types });
  const share = `${Math.round((field.count / sampled) * 100)}%`;
  return t('completion.field', { types, share });
}

function fieldItems(source: CompletionSource, quoted: boolean, under?: string): CompletionItem[] {
  const prefix = under ? `${under}.` : '';
  return source.fields
    .filter((field) => field.path.startsWith(prefix) && field.path !== under)
    .map((field, index) => {
      const name = field.path.slice(prefix.length);
      return {
        label: name,
        kind: 'field' as const,
        insertText: quoted ? name : keyText(name),
        detail: fieldDetail(field, source.sampled),
        sortText: `0${String(index).padStart(4, '0')}`,
      };
    });
}

function valueItems(
  spot: Extract<CompletionSpot, { at: 'value' }>,
  source: CompletionSource,
): CompletionItem[] {
  if (spot.part === 'projection') {
    if (spot.quoted) return [];
    return [
      { label: '1', kind: 'constant', insertText: '1', documentation: t('completion.include') },
      { label: '0', kind: 'constant', insertText: '0', documentation: t('completion.exclude') },
      ...operatorItems(PROJECTION_OPERATORS, false).map((item) => ({
        ...item,
        insertText: `{ ${item.insertText} }`,
      })),
    ];
  }
  if (spot.part === 'sort') {
    if (spot.quoted) return [];
    return [
      { label: '1', kind: 'constant', insertText: '1', documentation: t('completion.ascending') },
      {
        label: '-1',
        kind: 'constant',
        insertText: '-1',
        documentation: t('completion.descending'),
      },
    ];
  }
  if (spot.key === '$type') {
    return fieldTypes.map((type) => ({
      label: type,
      kind: 'type',
      insertText: spot.quoted ? type : JSON.stringify(type),
      documentation: t('completion.type', { type }),
    }));
  }
  if (spot.quoted) return [];
  const constants: CompletionItem[] = ['true', 'false', 'null'].map((name, index) => ({
    label: name,
    kind: 'constant',
    insertText: name,
    sortText: spot.key === '$exists' ? `0${index}` : `5${index}`,
  }));
  if (spot.key === '$exists') return constants.slice(0, 2);
  const usual = source.fields.find((field) => field.path === spot.field)?.types[0]?.type;
  const preferred = usual ? HELPER_FOR_TYPE[usual] : undefined;
  return [
    ...HELPERS.map((helper, index) => ({
      label: helper.label,
      kind: 'helper' as const,
      insertText: helper.snippet,
      snippet: true,
      documentation: t(helper.doc),
      ...(helper.name === preferred && { preselect: true }),
      sortText: `${helper.name === preferred ? '0' : '2'}${String(index).padStart(2, '0')}`,
    })),
    ...constants,
  ];
}

function collectionTarget(collection: string): string {
  return BARE_COLLECTION.test(collection)
    ? collection
    : `getCollection(${JSON.stringify(collection)})`;
}

/** Suggestions for a completion spot, from a source's fields and the query language. */
export function completionItems(spot: CompletionSpot, source: CompletionSource): CompletionItem[] {
  switch (spot.at) {
    case 'none':
      return [];
    case 'key': {
      if (spot.scope === 'operators') {
        return operatorItems(
          spot.part === 'projection' ? PROJECTION_OPERATORS : FIELD_OPERATORS,
          spot.quoted,
        );
      }
      if (spot.scope === 'elemMatch') {
        return [
          ...fieldItems(source, spot.quoted, spot.field),
          ...operatorItems(FIELD_OPERATORS, spot.quoted),
        ];
      }
      const fields = fieldItems(source, spot.quoted);
      return spot.part === 'filter'
        ? [...fields, ...operatorItems(TOP_OPERATORS, spot.quoted)]
        : fields;
    }
    case 'value':
      return valueItems(spot, source);
    case 'method':
      return spot.methods.map((method) => ({
        label: method,
        kind: 'method',
        insertText: METHOD_SNIPPETS[method] ?? method,
        snippet: true,
        documentation: t(`completion.method.${method}` as MessageKey),
      }));
    case 'collection': {
      const names = source.collections.length > 0 ? source.collections : [source.collection];
      return names.map((name) => ({
        label: name,
        kind: 'collection',
        insertText: literal(collectionTarget(name)),
        snippet: true,
        // The tab's own collection first.
        sortText: name === source.collection ? '0' : `1${name}`,
      }));
    }
    case 'statement': {
      const target = literal(collectionTarget(source.collection));
      return [
        {
          label: `db.${collectionTarget(source.collection)}.find(…)`,
          kind: 'statement',
          insertText: `db.${target}.find({ $0 })`,
          snippet: true,
          documentation: t('completion.statement'),
        },
      ];
    }
  }
}

/** Suggestions in a pipeline stage: field paths in `"$…"` strings, and expression operators. */
export function stageCompletionItems(
  spot: Extract<StageCompletionSpot, { at: 'fieldPath' | 'expression' }>,
  source: CompletionSource,
): CompletionItem[] {
  if (spot.at === 'fieldPath') {
    return source.fields.map((field, index) => ({
      label: field.path,
      kind: 'field',
      insertText: field.path,
      detail: fieldDetail(field, source.sampled),
      sortText: `0${String(index).padStart(4, '0')}`,
    }));
  }
  return expressionOperators.map((name, index) => ({
    label: name,
    kind: 'operator',
    insertText: spot.quoted ? name : `${literal(name)}: $0`,
    snippet: !spot.quoted,
    detail: t('completion.expression'),
    sortText: `1${String(index).padStart(3, '0')}`,
  }));
}

/** Stage operators, where a stage of a pipeline's text starts. */
export function stageOperatorItems(
  spot: Extract<PipelineCompletionSpot, { at: 'stageOperator' }>,
): CompletionItem[] {
  return stageOperators.map((name, index) => ({
    label: name,
    kind: 'operator',
    insertText: spot.quoted ? name : `${literal(name)}: $0`,
    snippet: !spot.quoted,
    detail: t('completion.stage'),
    documentation: t(`aggregate.stage.${name}`),
    sortText: String(index).padStart(3, '0'),
  }));
}
