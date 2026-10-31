// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/** Single-document changes, which can be undone during the session. Bulk changes cannot. */
export const undoKinds = ['update', 'idChange', 'insert', 'delete'] as const;
export type UndoKind = (typeof undoKinds)[number];

export const UndoListRequestSchema = z.strictObject({ connectionId: z.uuid() });
export type UndoListRequest = z.infer<typeof UndoListRequestSchema>;

export const UndoEntrySchema = z.object({
  undoId: z.uuid(),
  kind: z.enum(undoKinds),
  database: z.string(),
  collection: z.string(),
  /** The document's `_id` in shell syntax, e.g. `ObjectId("…")`. */
  id: z.string(),
  at: z.iso.datetime(),
});
export type UndoEntry = z.infer<typeof UndoEntrySchema>;

export const UndoListResponseSchema = z.object({
  /** Newest first. */
  entries: z.array(UndoEntrySchema),
});
export type UndoListResponse = z.infer<typeof UndoListResponseSchema>;

export const UndoRequestSchema = z.strictObject({ undoId: z.uuid() });
export type UndoRequest = z.infer<typeof UndoRequestSchema>;

/**
 * - `undone`: the change was taken back.
 * - `changed`: the document changed since; nothing was written.
 * - `gone`: the document no longer exists; nothing was written.
 * - `exists`: a deleted document could not come back: its `_id` is taken again.
 * - `expired`: the change is no longer kept (the session moved on, or it was undone).
 */
export const undoOutcomes = ['undone', 'changed', 'gone', 'exists', 'expired'] as const;
export type UndoOutcome = (typeof undoOutcomes)[number];

export const UndoResponseSchema = z.object({ outcome: z.enum(undoOutcomes) });
export type UndoResponse = z.infer<typeof UndoResponseSchema>;
