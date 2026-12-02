// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

const VersionSchema = z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);

/**
 * Why this build does not update itself: a development build, a Microsoft Store
 * install (the Store updates it), or one not made by Kwerro's release workflow
 * (forks, local packages), which has no key to check updates with.
 */
export const UPDATE_UNSUPPORTED_REASONS = ['development', 'store', 'not-a-release'] as const;

/** Why a check or a download failed, without the server's words. */
export const UPDATE_ERROR_CODES = ['OFFLINE', 'NOT_FOUND', 'BAD_SIGNATURE', 'FAILED'] as const;

/** Where updating stands, as main tells the renderer. */
export const UpdateStatusSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('unsupported'), reason: z.enum(UPDATE_UNSUPPORTED_REASONS) }),
  z.object({ state: z.literal('idle') }),
  z.object({ state: z.literal('checking') }),
  z.object({ state: z.literal('up-to-date'), checkedAt: z.iso.datetime() }),
  z.object({
    state: z.literal('available'),
    version: VersionSchema,
    releaseUrl: z.url(),
    /** False where the app cannot replace itself (deb and rpm): the release page is offered. */
    canInstall: z.boolean(),
  }),
  z.object({
    state: z.literal('downloading'),
    version: VersionSchema,
    percent: z.number().min(0).max(100),
  }),
  z.object({ state: z.literal('ready'), version: VersionSchema }),
  z.object({ state: z.literal('error'), code: z.enum(UPDATE_ERROR_CODES) }),
]);
export type UpdateStatus = z.infer<typeof UpdateStatusSchema>;

export const UpdateInstallRequestSchema = z.strictObject({
  /** Stop running jobs, shell inputs and change streams first, rather than waiting. */
  stopRunning: z.boolean(),
});
export type UpdateInstallRequest = z.infer<typeof UpdateInstallRequestSchema>;

export const UpdateInstallResponseSchema = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({
    blocked: z.object({
      jobs: z.number().int().nonnegative(),
      shells: z.number().int().nonnegative(),
      streams: z.number().int().nonnegative(),
    }),
  }),
]);
export type UpdateInstallResponse = z.infer<typeof UpdateInstallResponseSchema>;
