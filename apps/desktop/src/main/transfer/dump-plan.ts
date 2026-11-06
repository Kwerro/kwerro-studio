// SPDX-License-Identifier: GPL-3.0-or-later

import { dumpMetadataText, fieldOf, type BsonDocument } from '@burrowly/core';
import {
  SYSTEM_COLLECTION_PREFIX,
  type DumpCollectionType,
  type DumpTaskInput,
} from '@burrowly/shared';
import { UserFacingError } from '../ipc/user-facing-error';

/** A collection as the server lists it. */
export interface DumpListing {
  name: string;
  type: DumpCollectionType;
  options: BsonDocument;
  uuid?: string;
}

const BUCKETS_PREFIX = `${SYSTEM_COLLECTION_PREFIX}buckets.`;
const NO_OPTIONS: BsonDocument = { type: 'document', fields: [] };

const isSystem = (name: string) => name.startsWith(SYSTEM_COLLECTION_PREFIX);

/** A `listCollections` entry; undefined for a kind a dump does not know. */
export function readListing(entry: BsonDocument): DumpListing | undefined {
  const name = fieldOf(entry, 'name');
  const type = fieldOf(entry, 'type');
  if (name?.type !== 'string' || type?.type !== 'string') return undefined;
  if (type.value !== 'collection' && type.value !== 'view' && type.value !== 'timeseries') {
    return undefined;
  }
  const options = fieldOf(entry, 'options');
  const info = fieldOf(entry, 'info');
  const uuid = info?.type === 'document' ? fieldOf(info, 'uuid') : undefined;
  return {
    name: name.value,
    type: type.value,
    options: options?.type === 'document' ? options : NO_OPTIONS,
    ...(uuid?.type === 'binary' && {
      uuid: Buffer.from(uuid.base64, 'base64').toString('hex'),
    }),
  };
}

export interface DumpPlan {
  /** What gets metadata: everything but the buckets of a time-series collection. */
  listings: DumpListing[];
  /** What gets documents, read from a collection of that name. */
  sections: string[];
  /** Views: an archive lists every collection with a section, and theirs stays empty. */
  views: string[];
  /** System collections that are not dumped, as Restore would refuse them. */
  leftOut: number;
}

/**
 * What a dump of a database, or one collection of it, holds. A view is its
 * definition alone, and a time-series collection keeps its definition under
 * its own name and its documents under the name of its buckets.
 */
export function planDump(all: readonly DumpListing[], collection: string | null): DumpPlan {
  const chosen = all.filter(({ name }) =>
    collection === null ? !isSystem(name) : name === collection,
  );
  if (collection !== null && chosen.length === 0) {
    throw new UserFacingError('NOT_FOUND', 'That collection no longer exists.');
  }
  const names = new Set(all.map(({ name }) => name));
  const sections: string[] = [];
  for (const { name, type } of chosen) {
    if (type === 'collection') sections.push(name);
    if (type !== 'timeseries') continue;
    // A server that keeps them elsewhere would otherwise give a dump with no documents.
    const buckets = `${BUCKETS_PREFIX}${name}`;
    if (!names.has(buckets)) {
      throw new UserFacingError(
        'UNAVAILABLE',
        'This server does not list the buckets of a time-series collection, so it cannot be dumped.',
      );
    }
    sections.push(buckets);
  }
  const buckets = new Set(sections);
  const leftOut =
    collection === null ? all.filter(({ name }) => isSystem(name) && !buckets.has(name)).length : 0;
  const views = chosen.filter(({ type }) => type === 'view').map(({ name }) => name);
  return { listings: chosen, sections, views, leftOut };
}

/** The metadata of a collection, as the host writes it. */
export function dumpMetadataEntry(
  { name, type, options, uuid }: DumpListing,
  indexes: BsonDocument[],
): DumpTaskInput['metadata'][number] {
  return {
    collection: name,
    type,
    text: dumpMetadataText({
      options,
      indexes,
      ...(uuid !== undefined && { uuid }),
      collectionName: name,
      type,
    }),
  };
}
