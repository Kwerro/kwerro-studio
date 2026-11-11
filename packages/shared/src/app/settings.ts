// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/** The app's colours: the system's choice, or one of the two themes. */
export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

/** How a collection opens from the tree on a click or Enter. */
export const COLLECTION_OPEN_MODES = ['fields', 'script'] as const;
export type CollectionOpenMode = (typeof COLLECTION_OPEN_MODES)[number];

/** What start-up shows when sessions exist: the picker, the last session, or a new one. */
export const SESSION_STARTUPS = ['picker', 'last', 'new'] as const;
export type SessionStartup = (typeof SESSION_STARTUPS)[number];

/** The app's settings, kept by main in `settings.json`. */
export const SettingsSchema = z.object({
  version: z.literal(1),
  theme: z.enum(THEMES),
  collectionOpenMode: z.enum(COLLECTION_OPEN_MODES),
  /** Checking GitHub for new versions: off until the user turns it on. */
  updates: z.object({ enabled: z.boolean() }),
  /** Keeping a list of crashes on this machine. It is never sent by the app. */
  crashes: z.object({ keep: z.boolean() }),
  /** Named sessions: kept on this machine as the user works (on by default). */
  sessions: z.object({ keep: z.boolean(), startup: z.enum(SESSION_STARTUPS) }),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  theme: 'system',
  collectionOpenMode: 'fields',
  updates: { enabled: false },
  crashes: { keep: true },
  sessions: { keep: true, startup: 'picker' },
};

/**
 * The settings file as read from disk: a value that is missing or not valid
 * falls back to its default on its own, so one bad value never resets the rest.
 */
export const SettingsFileSchema = z.object({
  version: z.literal(1).catch(1),
  theme: z.enum(THEMES).catch(DEFAULT_SETTINGS.theme),
  collectionOpenMode: z.enum(COLLECTION_OPEN_MODES).catch(DEFAULT_SETTINGS.collectionOpenMode),
  updates: z
    .object({ enabled: z.boolean().catch(DEFAULT_SETTINGS.updates.enabled) })
    .catch(DEFAULT_SETTINGS.updates),
  crashes: z
    .object({ keep: z.boolean().catch(DEFAULT_SETTINGS.crashes.keep) })
    .catch(DEFAULT_SETTINGS.crashes),
  sessions: z
    .object({
      keep: z.boolean().catch(DEFAULT_SETTINGS.sessions.keep),
      startup: z.enum(SESSION_STARTUPS).catch(DEFAULT_SETTINGS.sessions.startup),
    })
    .catch(DEFAULT_SETTINGS.sessions),
});

/** A change to some settings; what it leaves out stays as it is. */
export const SettingsPatchSchema = z
  .strictObject({
    theme: z.enum(THEMES).optional(),
    collectionOpenMode: z.enum(COLLECTION_OPEN_MODES).optional(),
    updates: z.strictObject({ enabled: z.boolean() }).optional(),
    crashes: z.strictObject({ keep: z.boolean() }).optional(),
    sessions: z
      .strictObject({ keep: z.boolean().optional(), startup: z.enum(SESSION_STARTUPS).optional() })
      .refine((part) => Object.keys(part).length > 0, { message: 'Nothing to change' })
      .optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, { message: 'Nothing to change' });
export type SettingsPatch = z.input<typeof SettingsPatchSchema>;

/** Applies a change to settings, returning new settings. */
export function applySettingsPatch(settings: Settings, patch: SettingsPatch): Settings {
  return {
    ...settings,
    ...(patch.theme !== undefined && { theme: patch.theme }),
    ...(patch.collectionOpenMode !== undefined && {
      collectionOpenMode: patch.collectionOpenMode,
    }),
    ...(patch.updates !== undefined && { updates: { ...patch.updates } }),
    ...(patch.crashes !== undefined && { crashes: { ...patch.crashes } }),
    ...(patch.sessions !== undefined && { sessions: { ...settings.sessions, ...patch.sessions } }),
  };
}
