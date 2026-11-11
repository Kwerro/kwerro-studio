// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import {
  SessionNameSchema,
  SessionSchema,
  SessionSnapshotSchema,
  SessionSummarySchema,
  SESSIONS_MAX,
} from './session';

/** `sessions:list`: every readable session, the last one used first. */
export const SessionListRequestSchema = z.strictObject({});
export const SessionListResponseSchema = z.object({
  sessions: z.array(SessionSummarySchema).max(SESSIONS_MAX),
  /** The session opened last; null when none was. */
  lastOpenedId: z.uuid().nullable(),
  /** Session files that could not be read; they were moved aside, not deleted. */
  unreadable: z.number().int().nonnegative(),
});
export type SessionListResponse = z.infer<typeof SessionListResponseSchema>;

/**
 * `sessions:create`: a new session with the next free `Unnamed-N`. Nothing
 * is written until it has a tab or a name of the user's choosing.
 */
export const SessionCreateRequestSchema = z.strictObject({});
export const SessionCreateResponseSchema = z.object({ id: z.uuid(), name: SessionNameSchema });
export type SessionCreateResponse = z.infer<typeof SessionCreateResponseSchema>;

/** `sessions:open`: a session's tabs; it becomes the last one used. */
export const SessionOpenRequestSchema = z.strictObject({ id: z.uuid() });
export type SessionOpenRequest = z.infer<typeof SessionOpenRequestSchema>;
export const SessionOpenResponseSchema = z.object({ session: SessionSchema });
export type SessionOpenResponse = z.infer<typeof SessionOpenResponseSchema>;

/** `sessions:save`: keeps a session's tabs, as the user works. */
export const SessionSaveRequestSchema = z.strictObject({
  id: z.uuid(),
  snapshot: SessionSnapshotSchema,
});
export type SessionSaveRequest = z.infer<typeof SessionSaveRequestSchema>;
export const SessionSaveResponseSchema = z.object({
  /** When it was written; null when nothing was (an empty unnamed session, or sessions kept off). */
  updatedAt: z.iso.datetime().nullable(),
});
export type SessionSaveResponse = z.infer<typeof SessionSaveResponseSchema>;

/** `sessions:rename`: names must be unique, ignoring case. */
export const SessionRenameRequestSchema = z.strictObject({
  id: z.uuid(),
  name: SessionNameSchema,
});
export type SessionRenameRequest = z.infer<typeof SessionRenameRequestSchema>;
export const SessionRenameResponseSchema = z.object({ name: SessionNameSchema });
export type SessionRenameResponse = z.infer<typeof SessionRenameResponseSchema>;

/** `sessions:delete`: removes a session's file. */
export const SessionDeleteRequestSchema = z.strictObject({ id: z.uuid() });
export type SessionDeleteRequest = z.infer<typeof SessionDeleteRequestSchema>;
export const SessionDeleteResponseSchema = z.object({ deleted: z.boolean() });
export type SessionDeleteResponse = z.infer<typeof SessionDeleteResponseSchema>;
