// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The parts of an open tab that the renderer shows and a session keeps.
 * They live here so main can check a session's tabs against them.
 */

export const documentViews = ['tree', 'table', 'json'] as const;
export type DocumentView = (typeof documentViews)[number];

export const collectionSections = [
  'documents',
  'aggregation',
  'stats',
  'indexes',
  'schema',
  'validation',
  'files',
] as const;
export type CollectionSection = (typeof collectionSections)[number];

/** How the query is edited: one editor per part, or one shell-style script. */
export const queryEditorModes = ['fields', 'script'] as const;
export type QueryEditorMode = (typeof queryEditorModes)[number];

/** The parts of a server tab. */
export const serverSections = ['status', 'operations', 'users'] as const;
export type ServerSection = (typeof serverSections)[number];

/** How a pipeline is edited: stage by stage, or as one text. */
export const pipelineEditorModes = ['builder', 'raw'] as const;
export type PipelineEditorMode = (typeof pipelineEditorModes)[number];

/** How documents are written as Extended JSON. */
export const ejsonModes = ['relaxed', 'canonical'] as const;

/** The colours a tab group can have, as browsers offer them. */
export const tabGroupColors = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
] as const;
export type TabGroupColor = (typeof tabGroupColors)[number];
