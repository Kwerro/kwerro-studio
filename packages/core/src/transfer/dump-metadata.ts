// SPDX-License-Identifier: GPL-3.0-or-later

import { toExtendedJsonText } from '../ejson/text';
import { fieldOf, type BsonDocument, type BsonValue } from '../ejson/value';
import { FileFormatError } from './file-error';
import { parseJsonFileDocument } from './json-document';

/** What a dump says about one collection. Untrusted: nothing here has been checked. */
export interface DumpMetadata {
  options: BsonDocument;
  indexes: BsonDocument[];
  /** Hex digits without dashes. */
  uuid?: string;
  collectionName?: string;
  /** `collection`, `view` or `timeseries`. */
  type?: string;
}

const EMPTY: BsonDocument = { type: 'document', fields: [] };

const fault = (): never => {
  throw new FileFormatError('badMetadata', { document: 0 });
};

function optionalText(document: BsonDocument, name: string): string | undefined {
  const value = fieldOf(document, name);
  if (value === undefined) return undefined;
  return value.type === 'string' ? value.value : fault();
}

const asDocument = (value: BsonValue): BsonDocument =>
  value.type === 'document' ? value : fault();

/** Reads a `.metadata.json` file, or the metadata text of an archive. */
export function parseDumpMetadata(text: string): DumpMetadata {
  const parsed = parseJsonFileDocument(text);
  if (!parsed.ok) return fault();
  const document = parsed.value;

  const options = fieldOf(document, 'options') ?? EMPTY;
  const indexes = fieldOf(document, 'indexes') ?? { type: 'array', items: [] };
  if (indexes.type !== 'array') return fault();
  const uuid = optionalText(document, 'uuid');
  const collectionName = optionalText(document, 'collectionName');
  const type = optionalText(document, 'type');
  return {
    options: asDocument(options),
    indexes: indexes.items.map(asDocument),
    ...(uuid !== undefined && { uuid }),
    ...(collectionName !== undefined && { collectionName }),
    ...(type !== undefined && { type }),
  };
}

/** Writes the metadata text of one collection. Canonical, so that every type survives. */
export function dumpMetadataText({
  options,
  indexes,
  uuid,
  collectionName,
  type,
}: DumpMetadata): string {
  const fields: [string, BsonValue][] = [
    ['options', options],
    ['indexes', { type: 'array', items: indexes }],
  ];
  if (uuid !== undefined) fields.push(['uuid', { type: 'string', value: uuid }]);
  if (collectionName !== undefined) {
    fields.push(['collectionName', { type: 'string', value: collectionName }]);
  }
  if (type !== undefined) fields.push(['type', { type: 'string', value: type }]);
  return toExtendedJsonText({ type: 'document', fields }, 'canonical');
}

/** The `prelude.json` of a dump directory. */
export function dumpPreludeText(serverVersion: string, toolVersion: string): string {
  return JSON.stringify({ ServerVersion: serverVersion, ToolVersion: toolVersion });
}
