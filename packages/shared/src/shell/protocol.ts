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
/** The longest result a host may send: Extended JSON or text. */
export const SHELL_VALUE_MAX_LENGTH = 16 * 1024 * 1024;
/** Printed output kept per evaluation; past either limit the oldest lines are dropped and counted. */
export const SHELL_PRINT_MAX_LINES = 10_000;
export const SHELL_PRINT_MAX_BYTES = 8 * 1024 * 1024;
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

/**
 * How a value is shown. Data (documents, arrays, scalars, BSON values) comes as
 * canonical Extended JSON, so every BSON type is kept; anything else
 * (functions, maps, cycles, or data too large to send) comes as text.
 */
export const shellDataShapes = ['document', 'documents', 'value'] as const;
export type ShellDataShape = (typeof shellDataShapes)[number];

export const ShellDisplaySchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('data'),
    /** `document`: one plain object; `documents`: an array of them; `value`: any other data. */
    shape: z.enum(shellDataShapes),
    ejson: z.string().max(SHELL_VALUE_MAX_LENGTH),
    /** For `documents` over the size limit: how many are shown, of how many. */
    cutShort: z
      .strictObject({
        shown: z.number().int().nonnegative(),
        total: z.number().int().positive(),
      })
      .optional(),
  }),
  z.strictObject({ type: z.literal('text'), text: z.string().max(SHELL_VALUE_MAX_LENGTH) }),
]);
export type ShellDisplay = z.infer<typeof ShellDisplaySchema>;

export const ShellOutcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('value'), display: ShellDisplaySchema }),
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
  /** Printed lines, in batches; `dropped` counts lines left out of this batch to stay in budget. */
  z.strictObject({
    type: z.literal('print'),
    evaluationId: EvaluationIdSchema,
    lines: z
      .array(z.string().max(SHELL_PRINT_MAX_LENGTH))
      .max(SHELL_PRINT_MAX_LINES)
      .refine(
        (lines) => lines.reduce((total, line) => total + line.length, 0) <= SHELL_PRINT_MAX_BYTES,
      ),
    dropped: z.number().int().nonnegative(),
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
