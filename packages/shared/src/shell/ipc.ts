// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { DatabaseNameSchema } from '../browse/namespaces';
import { PipelineWritePreviewResponseSchema } from '../edit/pipeline';
import { ScriptWritePreviewResponseSchema } from '../edit/script';
import {
  SHELL_CODE_MAX_LENGTH,
  SHELL_GLOBALS_MAX,
  SHELL_PRINT_MAX_LENGTH,
  SHELL_PRINT_MAX_LINES,
  ShellErrorSchema,
  ShellOutcomeSchema,
  shellNotices,
} from './protocol';

/*
 * The shell's IPC between the renderer and main. Kept apart from the host
 * protocol (`./protocol`) so the shell host's bundle stays small.
 */

/** Shells open at once, across all connections: each is a process with up to 256 MB. */
export const SHELL_MAX_OPEN = 8;
/** An evaluation stops by itself after this long. */
export const SHELL_TIME_LIMIT_MS = 10 * 60 * 1000;
/** Printed output sent to the renderer in one event; past it, the oldest lines are dropped and counted. */
export const SHELL_OUTPUT_EVENT_MAX_BYTES = 4 * 1024 * 1024;
/** Inputs kept in history for each connection and database; the oldest go first. */
export const SHELL_HISTORY_PER_DATABASE = 1_000;
/** Inputs kept in history across all connections. */
export const SHELL_HISTORY_TOTAL = 5_000;
/** Inputs longer than this run but are not kept in history. */
export const SHELL_HISTORY_ENTRY_MAX_LENGTH = 64 * 1024;

const ShellIdSchema = z.uuid();

/** Where a shell runs, and where its history is kept: a connection and a database. */
export const ShellRefSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
});
export type ShellRef = z.infer<typeof ShellRefSchema>;

export const ShellOpenRequestSchema = ShellRefSchema;
export type ShellOpenRequest = ShellRef;

export const ShellOpenResponseSchema = z.object({ shellId: ShellIdSchema });
export type ShellOpenResponse = z.infer<typeof ShellOpenResponseSchema>;

export const ShellIdRequestSchema = z.strictObject({ shellId: ShellIdSchema });
export type ShellIdRequest = z.infer<typeof ShellIdRequestSchema>;

export const ShellEvaluateRequestSchema = z.strictObject({
  shellId: ShellIdSchema,
  /** Chosen by the renderer, so output that arrives first finds its entry. */
  evaluationId: z.uuid(),
  code: z.string().trim().min(1).max(SHELL_CODE_MAX_LENGTH),
});
export type ShellEvaluateRequest = z.infer<typeof ShellEvaluateRequestSchema>;

/**
 * Why a shell's process ended. `crashed`: it exited by itself. `protocolError`:
 * it sent something main does not accept. `killedAfterStop`: it did not stop
 * in time. `closed`: it was closed (Restart, its connection closed).
 */
export const shellEndReasons = ['crashed', 'protocolError', 'killedAfterStop', 'closed'] as const;
export type ShellEndReason = (typeof shellEndReasons)[number];

export const ShellEvaluateOutcomeSchema = z.union([
  ShellOutcomeSchema,
  z.strictObject({ kind: z.literal('hostEnded'), reason: z.enum(shellEndReasons) }),
]);
export type ShellEvaluateOutcome = z.infer<typeof ShellEvaluateOutcomeSchema>;

export const ShellEvaluateResponseSchema = z.object({
  outcome: ShellEvaluateOutcomeSchema,
  notice: z.enum(shellNotices).optional(),
});
export type ShellEvaluateResponse = z.infer<typeof ShellEvaluateResponseSchema>;

export const ShellStopResponseSchema = z.object({ stopped: z.boolean() });
export type ShellStopResponse = z.infer<typeof ShellStopResponseSchema>;

export const ShellCloseResponseSchema = z.object({ closed: z.boolean() });
export type ShellCloseResponse = z.infer<typeof ShellCloseResponseSchema>;

export const ShellHistoryEntrySchema = ShellRefSchema.extend({
  id: z.uuid(),
  ranAt: z.iso.datetime(),
  code: z.string().min(1).max(SHELL_HISTORY_ENTRY_MAX_LENGTH),
});
export type ShellHistoryEntry = z.infer<typeof ShellHistoryEntrySchema>;

export const ShellHistoryListResponseSchema = z.object({
  /** Newest first. */
  entries: z.array(ShellHistoryEntrySchema).max(SHELL_HISTORY_PER_DATABASE),
});
export type ShellHistoryListResponse = z.infer<typeof ShellHistoryListResponseSchema>;

export const ShellHistoryDeleteRequestSchema = ShellRefSchema.extend({
  /** One entry; without it, the database's whole shell history. */
  id: z.uuid().optional(),
});
export type ShellHistoryDeleteRequest = z.infer<typeof ShellHistoryDeleteRequestSchema>;

/** Printed lines of an evaluation, in batches: at most every 250 ms, at most 4 MB each. */
export const ShellOutputSchema = z.object({
  shellId: ShellIdSchema,
  evaluationId: z.uuid(),
  lines: z
    .array(z.string().max(SHELL_PRINT_MAX_LENGTH))
    .max(SHELL_PRINT_MAX_LINES)
    .refine(
      (lines) =>
        lines.reduce((total, line) => total + line.length, 0) <= SHELL_OUTPUT_EVENT_MAX_BYTES,
    ),
  /** Lines left out before this batch, oldest first, to stay within the limits. */
  dropped: z.number().int().nonnegative(),
});
export type ShellOutput = z.infer<typeof ShellOutputSchema>;

/**
 * A shell's state. `crashed`: its process ended by itself, or was ended for
 * misbehaving; Restart starts a new one. `closed`: its connection closed.
 */
export const shellStatuses = ['idle', 'running', 'crashed', 'closed'] as const;
export type ShellStatus = (typeof shellStatuses)[number];

export const ShellStatusEventSchema = z.object({
  shellId: ShellIdSchema,
  status: z.enum(shellStatuses),
  /** The shell's database, which `use` changes. */
  database: DatabaseNameSchema,
});
export type ShellStatusEvent = z.infer<typeof ShellStatusEventSchema>;

/** User and role commands that ask first. */
export const shellConfirmedUserCommands = [
  'updateUser',
  'dropUser',
  'revokeRolesFromUser',
  'updateRole',
  'dropRole',
  'revokePrivilegesFromRole',
  'revokeRolesFromRole',
] as const;
export type ShellConfirmedUserCommand = (typeof shellConfirmedUserCommands)[number];

/**
 * A destructive write waits for the user (policy A): main shows what it
 * would do, as Script mode's preview does, and the input pauses until
 * `shell:confirm` answers. A drop, or a write reaching every document,
 * needs the name typed. A user or role command says which user or role it
 * changes, and nothing else of the command.
 */
export const ShellConfirmRequestSchema = z.object({
  shellId: ShellIdSchema,
  evaluationId: z.uuid(),
  confirmId: z.uuid(),
  write: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('script'),
      preview: ScriptWritePreviewResponseSchema.omit({ previewId: true }),
    }),
    z.object({
      kind: z.literal('pipeline'),
      preview: PipelineWritePreviewResponseSchema.omit({ previewId: true }),
    }),
    z.object({
      kind: z.literal('user'),
      operation: z.enum(shellConfirmedUserCommands),
      name: z.string().max(1024),
      database: DatabaseNameSchema,
      by: z.enum(['name', 'yes']),
    }),
  ]),
});
export type ShellConfirmRequest = z.infer<typeof ShellConfirmRequestSchema>;

export const ShellConfirmAnswerSchema = z.strictObject({
  shellId: ShellIdSchema,
  confirmId: z.uuid(),
  confirmed: z.boolean(),
  /** The name the preview asked for, as typed. */
  confirmation: z.string().max(1024).optional(),
});
export type ShellConfirmAnswer = z.infer<typeof ShellConfirmAnswerSchema>;

export const ShellConfirmResponseSchema = z.object({
  /** False when the write no longer waits (its input stopped or ended). */
  accepted: z.boolean(),
});
export type ShellConfirmResponse = z.infer<typeof ShellConfirmResponseSchema>;

/** The longest password `passwordPrompt()` takes. */
export const SHELL_PASSWORD_MAX_LENGTH = 1024;

/**
 * The password prompt's answer. Only the prompt window may send it, and it
 * may send nothing else; Cancel closes the window instead.
 */
export const ShellPasswordAnswerSchema = z.strictObject({
  password: z.string().min(1).max(SHELL_PASSWORD_MAX_LENGTH),
});
export type ShellPasswordAnswer = z.infer<typeof ShellPasswordAnswerSchema>;

export const ShellPasswordResponseSchema = z.object({
  /** False when no prompt waits (its input stopped or ended). */
  accepted: z.boolean(),
});
export type ShellPasswordResponse = z.infer<typeof ShellPasswordResponseSchema>;

/** Collection names one `shell:complete` answer lists. */
export const SHELL_COMPLETE_MAX_COLLECTIONS = 1_000;

/** For completion: the collections of a database on the shell's connection. */
export const ShellCompleteRequestSchema = z.strictObject({
  shellId: ShellIdSchema,
  database: DatabaseNameSchema,
});
export type ShellCompleteRequest = z.infer<typeof ShellCompleteRequestSchema>;

export const ShellCompleteResponseSchema = z.object({
  collections: z.array(z.string().max(255)).max(SHELL_COMPLETE_MAX_COLLECTIONS),
});
export type ShellCompleteResponse = z.infer<typeof ShellCompleteResponseSchema>;

/**
 * For the editor: the shell's global names and, with `code`, whether it
 * compiles. The host compiles only and runs nothing; while an input runs,
 * the answer is empty.
 */
export const ShellGlobalsRequestSchema = z.strictObject({
  shellId: ShellIdSchema,
  code: z.string().max(SHELL_CODE_MAX_LENGTH).optional(),
});
export type ShellGlobalsRequest = z.infer<typeof ShellGlobalsRequestSchema>;

export const ShellGlobalsResponseSchema = z.object({
  names: z.array(z.string().min(1).max(200)).max(SHELL_GLOBALS_MAX),
  syntaxError: ShellErrorSchema.optional(),
});
export type ShellGlobalsResponse = z.infer<typeof ShellGlobalsResponseSchema>;
