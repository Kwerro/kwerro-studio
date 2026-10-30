// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/**
 * Plugin manifest (`plugin.json`) schema. The main process reads a manifest
 * from each folder in the plugins directory and refuses to load any plugin
 * whose manifest fails validation or targets an incompatible API version.
 *
 * This is the first draft of the API surface (version 0.x): it may change
 * without notice until it reaches 1.0.
 */

export const PLUGIN_API_VERSION = '0.1.0';

export const contributionPoints = [
  'sidebarPanels',
  'tabTypes',
  'commands',
  'contextMenus',
  'importers',
  'exporters',
  'themes',
  'backgroundTasks',
] as const;
export type ContributionPoint = (typeof contributionPoints)[number];

const PLUGIN_ID_PATTERN = /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const ContributionSchema = z.object({
  id: z.string().regex(PLUGIN_ID_PATTERN),
  title: z.string().min(1).max(200),
});

export const PluginManifestSchema = z.strictObject({
  id: z.string().min(3).max(100).regex(PLUGIN_ID_PATTERN),
  name: z.string().min(1).max(100),
  version: z.string().regex(SEMVER_PATTERN),
  description: z.string().max(500).optional(),
  license: z.string().min(1),
  apiVersion: z.string().regex(SEMVER_PATTERN),
  main: z.string().min(1),
  contributes: z.partialRecord(z.enum(contributionPoints), z.array(ContributionSchema)).default({}),
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export function parsePluginManifest(raw: unknown): PluginManifest {
  return PluginManifestSchema.parse(raw);
}

/**
 * Pre-1.0 APIs are compatible only within the same minor version; from 1.0
 * onwards, within the same major version (semver caret semantics).
 */
export function isApiVersionCompatible(
  requested: string,
  provided: string = PLUGIN_API_VERSION,
): boolean {
  const parse = (v: string) => v.split('-')[0]!.split('.').map(Number) as [number, number, number];
  const [rMajor, rMinor, rPatch] = parse(requested);
  const [pMajor, pMinor, pPatch] = parse(provided);
  if (rMajor !== pMajor) return false;
  if (pMajor === 0) return rMinor === pMinor && rPatch <= pPatch;
  return rMinor < pMinor || (rMinor === pMinor && rPatch <= pPatch);
}
