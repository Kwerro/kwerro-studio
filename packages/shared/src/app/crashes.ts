// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/** Which process ended: Burrowly's own hosts are named, Chromium's by their type. */
export const CRASH_PROCESSES = [
  'main',
  'renderer',
  'shell-host',
  'data-host',
  'gpu',
  'utility',
  'other',
] as const;
export type CrashProcess = (typeof CRASH_PROCESSES)[number];

/** The most crashes kept; the oldest go first. */
export const CRASHES_KEPT = 100;

/**
 * One crash, as Burrowly keeps it on this machine. It holds no message, no
 * memory and no document: which process ended and why, the versions, and for
 * main's own errors the error's name, code and where in Burrowly's code it
 * happened. Nothing here is ever sent by the app.
 */
export const CrashEntrySchema = z.object({
  id: z.uuid(),
  at: z.iso.datetime(),
  process: z.enum(CRASH_PROCESSES),
  /** Electron's reason, such as `crashed`, `oom` or `killed`. */
  reason: z.string().regex(/^[a-z-]{1,40}$/),
  exitCode: z.number().int().nullable(),
  versions: z.object({
    app: z.string().max(40),
    electron: z.string().max(40),
    os: z.string().max(80),
    arch: z.string().max(20),
  }),
  error: z
    .object({
      name: z.string().regex(/^[A-Za-z]{1,60}$/),
      code: z
        .string()
        .regex(/^[A-Z0-9_]{1,60}$/)
        .optional(),
      /** `function (file:line:column)` in Burrowly's bundle, at most 20. */
      frames: z.array(z.string().max(200)).max(20),
    })
    .optional(),
});
export type CrashEntry = z.infer<typeof CrashEntrySchema>;

export const CrashListResponseSchema = z.object({ crashes: z.array(CrashEntrySchema) });
export type CrashListResponse = z.infer<typeof CrashListResponseSchema>;

export const CrashDeleteRequestSchema = z.union([
  z.strictObject({ id: z.uuid() }),
  z.strictObject({ all: z.literal(true) }),
]);
export type CrashDeleteRequest = z.infer<typeof CrashDeleteRequestSchema>;
