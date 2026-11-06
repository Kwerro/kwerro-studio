// SPDX-License-Identifier: GPL-3.0-or-later

import type {
  DumpCollectionType,
  JobInfo,
  JobReport,
  RestoreAction,
  RestoreLeftOutReason,
  RestoreNote,
  RestoredState,
} from '@burrowly/shared';
import type { MessageKey } from '../i18n';

export const ACTION_WORDS: Record<RestoreAction, MessageKey> = {
  create: 'restore.action.create',
  add: 'restore.action.add',
  replace: 'restore.action.replace',
  keep: 'restore.action.keep',
};

export const TYPE_WORDS: Record<DumpCollectionType, MessageKey | null> = {
  collection: null,
  view: 'restore.type.view',
  timeseries: 'restore.type.timeseries',
};

export const NOTE_WORDS: Record<RestoreNote, MessageKey> = {
  ttl: 'restore.note.ttl',
  script: 'restore.note.script',
  optionsLeftOut: 'restore.note.optionsLeftOut',
  indexesLeftOut: 'restore.note.indexesLeftOut',
  noMetadata: 'restore.note.noMetadata',
  dropsFirst: 'restore.note.dropsFirst',
  typeClash: 'restore.note.typeClash',
};

export const LEFT_OUT_WORDS: Record<RestoreLeftOutReason, MessageKey> = {
  systemDatabase: 'restore.leftOut.systemDatabase',
  systemCollection: 'restore.leftOut.systemCollection',
  oplog: 'restore.leftOut.oplog',
  badName: 'restore.leftOut.badName',
  badMetadata: 'restore.leftOut.badMetadata',
  unknownType: 'restore.leftOut.unknownType',
  duplicate: 'restore.leftOut.duplicate',
};

export const STATE_WORDS: Record<RestoredState, MessageKey> = {
  restored: 'restore.state.restored',
  notSwapped: 'restore.state.notSwapped',
  failed: 'restore.state.failed',
  kept: 'restore.state.kept',
};

/** The sentence that says how a finished restore ended. */
export function restoreOutcomeKey({ state }: JobInfo, report: JobReport): MessageKey {
  if (state === 'cancelled') return 'restore.outcome.cancelled';
  if (state === 'failed') return 'restore.outcome.failed';
  const short =
    report.failed > 0 ||
    report.collections?.some(({ state: ended }) => ended !== 'restored' && ended !== 'kept');
  return short ? 'restore.outcome.partly' : 'restore.outcome.done';
}

/**
 * Whether a restore left a collection as it was before, where the preview
 * said it would change. The report then says that the target is untouched there.
 */
export const leftSomeAsTheyWere = (report: JobReport): boolean =>
  report.collections?.some(({ state }) => state === 'notSwapped') ?? false;
