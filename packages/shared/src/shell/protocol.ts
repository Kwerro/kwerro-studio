// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/*
 * The messages between main and a shell host (the utility process that runs
 * user JavaScript in QuickJS). Main treats the host as untrusted, like the
 * renderer: every message it receives is checked against these schemas, and
 * one that does not fit ends the host.
 */

/** The longest printed line a host may send; the prelude cuts longer ones. */
export const SHELL_PRINT_MAX_LENGTH = 1024 * 1024;
/** The longest displayed value a host may send. */
export const SHELL_VALUE_MAX_LENGTH = 16 * 1024 * 1024;
/** The longest input main sends for evaluation. */
export const SHELL_CODE_MAX_LENGTH = 1024 * 1024;

const EvaluationIdSchema = z.uuid();

export const ShellErrorSchema = z.strictObject({
  /** The error's name, such as `TypeError`, or `Uncaught` for a thrown non-error value. */
  name: z.string().max(200),
  message: z.string().max(SHELL_PRINT_MAX_LENGTH),
  /** Where in the input it happened, counted from 1, when known. */
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
});
export type ShellError = z.infer<typeof ShellErrorSchema>;

/** Why an evaluation stopped before it finished. */
export const shellStopReasons = ['stop', 'timeLimit', 'memory'] as const;
export type ShellStopReason = (typeof shellStopReasons)[number];

export const ShellOutcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('value'), text: z.string().max(SHELL_VALUE_MAX_LENGTH) }),
  /** The input finished with no value to show (`undefined`, a declaration). */
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('error'), error: ShellErrorSchema }),
  z.strictObject({
    kind: z.literal('stopped'),
    reason: z.enum(shellStopReasons),
    /** The shell started again, so its variables are gone (after running out of memory). */
    restarted: z.boolean(),
  }),
]);
export type ShellOutcome = z.infer<typeof ShellOutcomeSchema>;

/**
 * Notices about how an input ran. `localDeclarations`: the input used
 * top-level `await`, so it ran as an async function and its declarations
 * stay in that input.
 */
export const shellNotices = ['localDeclarations'] as const;
export type ShellNotice = (typeof shellNotices)[number];

export const ShellHostMessageSchema = z.discriminatedUnion('type', [
  /** The engine is loaded and the shell can evaluate. */
  z.strictObject({ type: z.literal('ready') }),
  z.strictObject({
    type: z.literal('print'),
    evaluationId: EvaluationIdSchema,
    text: z.string().max(SHELL_PRINT_MAX_LENGTH),
  }),
  z.strictObject({
    type: z.literal('result'),
    evaluationId: EvaluationIdSchema,
    outcome: ShellOutcomeSchema,
    notice: z.enum(shellNotices).optional(),
  }),
]);
export type ShellHostMessage = z.infer<typeof ShellHostMessageSchema>;

export const ShellHostRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('evaluate'),
    evaluationId: EvaluationIdSchema,
    code: z.string().max(SHELL_CODE_MAX_LENGTH),
    timeLimitMs: z.number().int().positive(),
  }),
  z.strictObject({ type: z.literal('stop'), evaluationId: EvaluationIdSchema }),
]);
export type ShellHostRequest = z.infer<typeof ShellHostRequestSchema>;
