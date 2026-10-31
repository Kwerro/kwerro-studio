// SPDX-License-Identifier: GPL-3.0-or-later

import { fieldOf, type BsonValue, type PathSegment } from '@burrowly/core';

/** What a row of the tree view stands for: a whole document, a field, or an array item. */
export type RowLabel =
  | { kind: 'document'; number: number }
  | { kind: 'field'; name: string }
  | { kind: 'index'; index: number };

/** The label of a field or array item, i.e. anything inside a document. */
export type ChildLabel = Exclude<RowLabel, { kind: 'document' }>;

export interface ValueRow {
  key: string;
  parentKey: string | null;
  depth: number;
  position: number;
  setSize: number;
  label: RowLabel;
  /** Where the row is in its document; empty for the document itself. */
  path: PathSegment[];
  value: BsonValue;
  expandable: boolean;
  expanded: boolean;
}

/** The children of a document or array; nothing for scalars. */
export function childrenOf(value: BsonValue): [ChildLabel, BsonValue][] {
  if (value.type === 'document') {
    return value.fields.map(([name, child]) => [{ kind: 'field', name }, child]);
  }
  if (value.type === 'array') {
    return value.items.map((child, index) => [{ kind: 'index', index }, child]);
  }
  return [];
}

/** The key of the tree row at a place in a document of the page. */
export function rowKeyOf(index: number, path: PathSegment[]): string {
  return [`doc:${index}`, ...path.map((segment) => JSON.stringify(segment))].join('/');
}

/** The position on the page of the document a tree row belongs to (keys start `doc:<n>`). */
export function documentIndexOf(rowKey: string): number {
  return Number(/^doc:(\d+)/.exec(rowKey)?.[1] ?? -1);
}

export function isContainer(value: BsonValue): boolean {
  return value.type === 'document' || value.type === 'array';
}

/**
 * Flattens a page of documents into tree rows. Documents start expanded and
 * nested values collapsed; `toggled` holds the keys the user flipped.
 */
export function flattenDocuments(
  documents: BsonValue[],
  firstNumber: number,
  toggled: ReadonlySet<string>,
): ValueRow[] {
  const rows: ValueRow[] = [];

  const add = (
    key: string,
    parentKey: string | null,
    depth: number,
    position: number,
    setSize: number,
    label: RowLabel,
    path: PathSegment[],
    value: BsonValue,
  ): void => {
    const expandable = isContainer(value) && childrenOf(value).length > 0;
    const expanded = expandable && (depth === 0) !== toggled.has(key);
    rows.push({
      key,
      parentKey,
      depth,
      position,
      setSize,
      label,
      path,
      value,
      expandable,
      expanded,
    });
    if (!expanded) return;
    const children = childrenOf(value);
    children.forEach(([childLabel, child], index) => {
      const segment = childLabel.kind === 'field' ? childLabel.name : childLabel.index;
      add(
        `${key}/${JSON.stringify(segment)}`,
        key,
        depth + 1,
        index + 1,
        children.length,
        childLabel,
        [...path, segment],
        child,
      );
    });
  };

  documents.forEach((document, index) =>
    add(
      `doc:${index}`,
      null,
      0,
      index + 1,
      documents.length,
      { kind: 'document', number: firstNumber + index },
      [],
      document,
    ),
  );
  return rows;
}

/** The most columns the table shows; beyond that, fields are reached through the tree view. */
export const MAX_TABLE_COLUMNS = 500;

/** Table columns: `_id` first, then every top-level field in order of first appearance. */
export function tableColumns(documents: BsonValue[]): string[] {
  const seen = new Set<string>(['_id']);
  const columns = ['_id'];
  for (const document of documents) {
    if (document.type !== 'document') continue;
    for (const [name] of document.fields) {
      if (seen.has(name)) continue;
      seen.add(name);
      columns.push(name);
      if (columns.length === MAX_TABLE_COLUMNS) return columns;
    }
  }
  return documents.some((document) => fieldOf(document, '_id')) ? columns : columns.slice(1);
}
