// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema, collectionTypes } from '../browse/namespaces';
import { pageSizes } from '../browse/documents';
import {
  collectionSections,
  documentViews,
  ejsonModes,
  pipelineEditorModes,
  queryEditorModes,
  serverSections,
  tabGroupColors,
} from '../browse/tabs';
import { QUERY_TEXT_MAX_LENGTH, QuerySchema } from '../query/query';
import { SHELL_CODE_MAX_LENGTH } from '../shell/protocol';

/**
 * Named query sessions: the open tabs and what is typed in them, saved as
 * the user works and opened again later. A session never holds results,
 * output or anything read from a server, and refers to saved connections by
 * id only, never by address or credentials.
 */

/** The most sessions kept; creating another is refused until one is deleted. */
export const SESSIONS_MAX = 200;
/** The most tabs a session keeps. */
export const SESSION_TABS_MAX = 100;
/** The largest session file, in bytes of JSON. */
export const SESSION_FILE_MAX_BYTES = 4 * 1024 * 1024;
export const SESSION_NAME_MAX_LENGTH = 100;
/** The most stages of a pipeline a session keeps. */
export const SESSION_PIPELINE_STAGES_MAX = 200;
/** New sessions are called `Unnamed-1`, `Unnamed-2`, …: the lowest number free. */
export const UNNAMED_SESSION_PREFIX = 'Unnamed-';

/** A session's name: trimmed, 1 to 100 characters, without control characters. */
export const SessionNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(SESSION_NAME_MAX_LENGTH)
  // eslint-disable-next-line no-control-regex -- control characters are what is refused
  .refine((name) => !/[\u0000-\u001f\u007f]/.test(name), { message: 'Control characters' });

const TextSchema = z.string().max(QUERY_TEXT_MAX_LENGTH);

/** A tab's own name, e.g. a duplicate's "orders (duplicate)"; absent in older files. */
export const SessionTabTitleSchema = z.string().trim().min(1).max(SESSION_NAME_MAX_LENGTH);

/** The tab's group: an index into the snapshot's `groups`; absent when ungrouped (and in older files). */
const TabGroupIndexSchema = z.number().int().nonnegative().max(SESSION_TABS_MAX).optional();

/** A tab group as a session keeps it; its tabs name it by index. */
export const SessionTabGroupSchema = z.strictObject({
  /** May be empty: the chip then shows only its colour. */
  name: z.string().trim().max(SESSION_NAME_MAX_LENGTH),
  color: z.enum(tabGroupColors),
  collapsed: z.boolean(),
});
export type SessionTabGroup = z.infer<typeof SessionTabGroupSchema>;

const PipelineStageSchema = z.strictObject({
  operator: z.string().max(64),
  body: TextSchema,
  enabled: z.boolean(),
});

export const SessionCollectionTabSchema = z.strictObject({
  kind: z.literal('collection'),
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
  title: SessionTabTitleSchema.optional(),
  group: TabGroupIndexSchema,
  type: z.enum(collectionTypes),
  editorMode: z.enum(queryEditorModes),
  /** The Fields-mode query as typed, which may never have run. */
  draft: QuerySchema,
  script: TextSchema,
  optionsOpen: z.boolean(),
  section: z.enum(collectionSections),
  view: z.enum(documentViews),
  jsonMode: z.enum(ejsonModes),
  pageSize: z.union(pageSizes.map((size) => z.literal(size))),
  pipeline: z.strictObject({
    mode: z.enum(pipelineEditorModes),
    stages: z.array(PipelineStageSchema).max(SESSION_PIPELINE_STAGES_MAX),
    raw: TextSchema,
    sampleInput: z.boolean(),
  }),
});
export type SessionCollectionTab = z.infer<typeof SessionCollectionTabSchema>;

export const SessionShellTabSchema = z.strictObject({
  kind: z.literal('shell'),
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  title: SessionTabTitleSchema.optional(),
  group: TabGroupIndexSchema,
  /** The input as typed; the output is never kept. */
  draft: z.string().max(SHELL_CODE_MAX_LENGTH),
});
export type SessionShellTab = z.infer<typeof SessionShellTabSchema>;

export const SessionServerTabSchema = z.strictObject({
  kind: z.literal('server'),
  connectionId: z.uuid(),
  section: z.enum(serverSections),
  database: DatabaseNameSchema.nullable(),
  group: TabGroupIndexSchema,
});
export type SessionServerTab = z.infer<typeof SessionServerTabSchema>;

export const SessionTabSchema = z.discriminatedUnion('kind', [
  SessionCollectionTabSchema,
  SessionShellTabSchema,
  SessionServerTabSchema,
]);
export type SessionTab = z.infer<typeof SessionTabSchema>;

/** What the renderer sends to be kept: its tabs, and which one is shown. */
export const SessionSnapshotSchema = z
  .strictObject({
    tabs: z.array(SessionTabSchema).max(SESSION_TABS_MAX),
    /** The index of the tab shown; null when none is. */
    activeTab: z.number().int().nonnegative().nullable(),
    /** The tab groups, which tabs name by index; absent in older files. */
    groups: z.array(SessionTabGroupSchema).max(SESSION_TABS_MAX).optional(),
  })
  .refine((snapshot) => snapshot.activeTab === null || snapshot.activeTab < snapshot.tabs.length, {
    message: 'The active tab is not one of the tabs',
  })
  .refine(
    (snapshot) =>
      snapshot.tabs.every(
        (tab) => tab.group === undefined || tab.group < (snapshot.groups?.length ?? 0),
      ),
    { message: 'A tab names a group that is not there' },
  );
export type SessionSnapshot = z.infer<typeof SessionSnapshotSchema>;

export const emptySessionSnapshot: SessionSnapshot = { tabs: [], activeTab: null };

/** A session as kept on disk, in `sessions/<id>.json`. */
export const SessionSchema = z.object({
  version: z.literal(1),
  id: z.uuid(),
  name: SessionNameSchema,
  createdAt: z.iso.datetime(),
  /** When its tabs or name last changed. */
  updatedAt: z.iso.datetime(),
  /** When it was last opened; the newest is the last session used. */
  openedAt: z.iso.datetime(),
  snapshot: SessionSnapshotSchema,
});
export type Session = z.infer<typeof SessionSchema>;

/** A session as the picker lists it, without what is typed in its tabs. */
export const SessionSummarySchema = z.object({
  id: z.uuid(),
  name: SessionNameSchema,
  updatedAt: z.iso.datetime(),
  openedAt: z.iso.datetime(),
  tabCount: z.number().int().nonnegative(),
  /** The connections its tabs use, each with how many tabs use it, in tab order. */
  connections: z
    .array(z.object({ connectionId: z.uuid(), tabs: z.number().int().positive() }))
    .max(SESSION_TABS_MAX),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

/** The connections a session's tabs use, in the order of the tabs. */
export function sessionConnections(snapshot: SessionSnapshot): SessionSummary['connections'] {
  const counts = new Map<string, number>();
  for (const tab of snapshot.tabs) {
    counts.set(tab.connectionId, (counts.get(tab.connectionId) ?? 0) + 1);
  }
  return [...counts].map(([connectionId, tabs]) => ({ connectionId, tabs }));
}

/** The lowest `Unnamed-N` that no session is called, ignoring case. */
export function nextUnnamedName(names: Iterable<string>): string {
  const taken = new Set<number>();
  const pattern = new RegExp(`^${UNNAMED_SESSION_PREFIX}([1-9][0-9]{0,8})$`, 'i');
  for (const name of names) {
    const match = pattern.exec(name.trim());
    if (match?.[1]) taken.add(Number(match[1]));
  }
  let n = 1;
  while (taken.has(n)) n += 1;
  return `${UNNAMED_SESSION_PREFIX}${n}`;
}

/** Whether two session names clash: names are unique, ignoring case and outer spaces. */
export const sameSessionName = (a: string, b: string): boolean =>
  a.trim().toLocaleLowerCase('en') === b.trim().toLocaleLowerCase('en');
