// SPDX-License-Identifier: GPL-3.0-or-later

import type { Document, MongoClient } from 'mongodb';
import type { BsonDocument } from '@burrowly/core';
import {
  RESTORE_STAGING_PATTERN,
  SYSTEM_COLLECTION_PREFIX,
  SYSTEM_DATABASES,
  type CollectionType,
} from '@burrowly/shared';
import { numericCode } from '../browse/browse-errors';
import { UserFacingError } from '../ipc/user-facing-error';
import { toDriverValue } from '../query/to-driver';

/*
 * The changes a restore makes besides writing documents: creating
 * collections and views, building indexes, swapping a staged collection in
 * and dropping. Each is checked here as well as where the restore is
 * planned: no system database or collection is ever touched, and only a
 * staging collection may be renamed.
 */

/** The database a restore writes into: each collection's kind, by name. */
export interface RestoreTargetListing {
  collections: { name: string; type: CollectionType }[];
  sharded: boolean;
}

export type RestoreStep =
  | { kind: 'create'; name: string; options: BsonDocument }
  | { kind: 'index'; name: string; index: BsonDocument }
  | { kind: 'rename'; from: string; to: string; dropTarget: boolean }
  | { kind: 'drop'; name: string };

const NAMESPACE_NOT_FOUND = 26;

const refused = () =>
  new UserFacingError(
    'INVALID_REQUEST',
    'A restore cannot change system databases or collections.',
  );

const isSystem = (name: string) => name.startsWith(SYSTEM_COLLECTION_PREFIX);

/** Refuses a step on a system namespace, and a rename of anything but a staging collection. */
export function assertRestoreStep(database: string, step: RestoreStep): void {
  if (SYSTEM_DATABASES.includes(database)) throw refused();
  const names = step.kind === 'rename' ? [step.from, step.to] : [step.name];
  if (names.some(isSystem)) throw refused();
  if (step.kind === 'rename') {
    if (!RESTORE_STAGING_PATTERN.test(step.from) || RESTORE_STAGING_PATTERN.test(step.to)) {
      throw refused();
    }
  }
}

/** Runs one step. Dropping what is already gone is not an error. */
export async function runRestoreStep(
  client: MongoClient,
  database: string,
  step: RestoreStep,
  comment: string,
): Promise<void> {
  assertRestoreStep(database, step);
  const db = client.db(database);
  switch (step.kind) {
    case 'create': {
      const options = toDriverValue(step.options) as Document;
      await db.command({ create: step.name, ...options, comment });
      return;
    }
    case 'index':
      await db.command({
        createIndexes: step.name,
        indexes: [toDriverValue(step.index)],
        comment,
      });
      return;
    case 'rename':
      await client.db('admin').command({
        renameCollection: `${database}.${step.from}`,
        to: `${database}.${step.to}`,
        dropTarget: step.dropTarget,
        comment,
      });
      return;
    case 'drop':
      try {
        await db.command({ drop: step.name, comment });
      } catch (error: unknown) {
        if (numericCode(error) !== NAMESPACE_NOT_FOUND) throw error;
      }
  }
}
