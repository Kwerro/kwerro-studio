// SPDX-License-Identifier: GPL-3.0-or-later

import { parseCanonical, toExtendedJsonText, type BsonValue } from '@burrowly/core';
import { indexKeyKinds, type IndexInfo, type IndexKeyKind, type IndexSpec } from '@burrowly/shared';
import type { MessageKey } from '../i18n';

/** Options the server adds by itself: a rebuilt index gets them again. */
const AUTOMATIC_OPTIONS = new Set(['2dsphereIndexVersion', 'textIndexVersion']);
/** Options the index form holds, by the name the server lists them under. */
const FORM_OPTIONS = new Set(['collation', 'wildcardProjection', 'weights', 'default_language']);

const isKind = (kind: string): kind is IndexKeyKind =>
  (indexKeyKinds as readonly string[]).includes(kind);

/** A canonical Extended JSON document as the plainer text a user would type. */
const relaxed = (value: BsonValue): string => toExtendedJsonText(value, 'relaxed');

/** The options other than the ones listed apart, by name. */
function otherOptions(index: IndexInfo): Map<string, BsonValue> {
  const options = new Map<string, BsonValue>();
  if (!index.otherOptions) return options;
  const document = parseCanonical(index.otherOptions);
  if (document.type !== 'document') return options;
  for (const [name, value] of document.fields) options.set(name, value);
  return options;
}

/**
 * Why an index cannot be edited here, or null when it can. Editing drops the
 * index and builds it again from the form, so the form must hold all of it.
 */
export function editRefusal(index: IndexInfo): MessageKey | null {
  if (index.name === '_id_') return 'indexes.edit.off.id';
  // A text index lists its keys as _fts and _ftsx, not as the fields it was made from.
  if (index.key.some(([field, kind]) => field === '_fts' || kind === 'text')) {
    return 'indexes.edit.off.text';
  }
  if (index.key.some(([, kind]) => !isKind(kind))) return 'indexes.edit.off.options';
  for (const name of otherOptions(index).keys()) {
    if (!FORM_OPTIONS.has(name) && !AUTOMATIC_OPTIONS.has(name)) return 'indexes.edit.off.options';
  }
  return null;
}

/** The form's settings for an index as listed: what it would be built with again. */
export function specOfIndex(index: IndexInfo): IndexSpec {
  const options = otherOptions(index);
  const text = (name: string): string | undefined => {
    const value = options.get(name);
    return value?.type === 'document' ? relaxed(value) : undefined;
  };
  const language = options.get('default_language');
  const collation = text('collation');
  const wildcardProjection = text('wildcardProjection');
  const weights = text('weights');
  const partial = index.partialFilterExpression
    ? relaxed(parseCanonical(index.partialFilterExpression))
    : undefined;
  return {
    keys: index.key.map(([field, kind]) => ({ field, kind: isKind(kind) ? kind : '1' })),
    name: index.name,
    ...(index.unique && { unique: true }),
    ...(index.sparse && { sparse: true }),
    ...(index.hidden && { hidden: true }),
    ...(index.expireAfterSeconds !== undefined && {
      expireAfterSeconds: index.expireAfterSeconds,
    }),
    ...(partial !== undefined && { partialFilterExpression: partial }),
    ...(collation !== undefined && { collation }),
    ...(wildcardProjection !== undefined && { wildcardProjection }),
    ...(weights !== undefined && { weights }),
    ...(language?.type === 'string' && { defaultLanguage: language.value }),
  };
}
