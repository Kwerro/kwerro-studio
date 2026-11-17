// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import {
  dateText,
  leafText,
  linesToText,
  toExtendedJsonText,
  toJsonLines,
  valueAt,
  type BsonValue,
  type EJsonMode,
  type PathSegment,
} from '@burrowly/core';
import { COPY_TEXT_MAX_LENGTH } from '@burrowly/shared';
import type { MenuItem } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t, type MessageKey } from '../i18n';

/** What each Copy item of a field's menu puts on the clipboard. */
export interface CopyTexts {
  /** The value as plain text: a string without quotes, an ObjectId's hex. */
  value?: string;
  /** The value as Extended JSON, in the view's mode. */
  json?: string;
  /** `"name": value`, for a field of a document (not an array item). */
  field?: string;
  /** The field's name, or an item's index. */
  key?: string;
  /** The dotted path from the document, e.g. `address.city` or `tags.0`. */
  path?: string;
  /** The whole document as pretty Extended JSON. */
  document: string;
}

const pretty = (value: BsonValue, mode: EJsonMode): string => linesToText(toJsonLines(value, mode));

/** A value as plain text, the way a user would type it elsewhere. */
export function plainText(value: BsonValue, mode: EJsonMode): string {
  switch (value.type) {
    case 'document':
    case 'array':
      return pretty(value, mode);
    case 'objectId':
      return value.hex;
    case 'date':
      return dateText(value.ms);
    default:
      return leafText(value);
  }
}

/** The texts of a place in a document; only `document` for the document itself. */
export function copyTexts(document: BsonValue, path: PathSegment[], mode: EJsonMode): CopyTexts {
  const texts: CopyTexts = { document: pretty(document, mode) };
  const value = path.length > 0 ? valueAt(document, path) : undefined;
  const last = path.at(-1);
  if (!value || last === undefined) return texts;
  const json =
    value.type === 'document' || value.type === 'array'
      ? pretty(value, mode)
      : toExtendedJsonText(value, mode);
  return {
    ...texts,
    value: plainText(value, mode),
    json,
    key: String(last),
    path: path.join('.'),
    ...(typeof last === 'string' && { field: `${JSON.stringify(last)}: ${json}` }),
  };
}

/** The last copy, for the status line that says it happened. */
export const useCopyNotice = create<{ message: string | null; at: number }>(() => ({
  message: null,
  at: 0,
}));

/** Puts text on the clipboard through main, and says so. */
export async function copyText(text: string): Promise<void> {
  try {
    await window.burrowly.app.copyText({ text });
    useCopyNotice.setState({ message: t('copy.done'), at: Date.now() });
  } catch (error: unknown) {
    useCopyNotice.setState({
      message: t('copy.failed', { message: errorMessage(error) }),
      at: Date.now(),
    });
  }
}

/** Documents as one pretty Extended JSON array, as Copy all puts them on the clipboard. */
export function documentsText(documents: BsonValue[], mode: EJsonMode): string {
  return pretty({ type: 'array', items: documents }, mode);
}

/** Copies a whole document, as Copy document in its menu does. */
export function copyDocument(document: BsonValue, mode: EJsonMode): Promise<void> {
  return copyText(pretty(document, mode));
}

/** Copies every document shown as one JSON array, unless that is more than the clipboard takes. */
export async function copyDocuments(documents: BsonValue[], mode: EJsonMode): Promise<void> {
  const text = documentsText(documents, mode);
  if (text.length > COPY_TEXT_MAX_LENGTH) {
    useCopyNotice.setState({ message: t('copy.allTooLarge'), at: Date.now() });
    return;
  }
  await copyText(text);
}

/**
 * The Copy groups of a field's context menu: the value, field, key and path
 * first, then the document. For the document itself only Copy document.
 */
export function copyMenu(
  document: BsonValue | undefined,
  path: PathSegment[],
  mode: EJsonMode,
): MenuItem[] {
  if (!document) return [];
  const texts = copyTexts(document, path, mode);
  const items: [MessageKey, string | undefined][] = [
    ['copy.value', texts.value],
    ['copy.json', texts.json],
    ['copy.field', texts.field],
    ['copy.key', texts.key],
    ['copy.path', texts.path],
  ];
  const fieldItems = items.flatMap(([label, text]): MenuItem[] =>
    text === undefined ? [] : [{ label: t(label), onSelect: () => void copyText(text) }],
  );
  return [
    ...fieldItems,
    {
      label: t('copy.document'),
      onSelect: () => void copyText(texts.document),
      separator: true,
    },
  ];
}

/** Joins menu groups, each after a divider; empty groups are left out. */
export function menuGroups(...groups: MenuItem[][]): MenuItem[] {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group) =>
      group.map((item, index) => (index === 0 ? { ...item, separator: true } : item)),
    );
}
