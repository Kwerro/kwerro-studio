// SPDX-License-Identifier: GPL-3.0-or-later

import type { UpdateSupport } from './update-service';

/** What decides whether this build updates itself. */
export interface BuildFacts {
  /** False when run from source (`app.isPackaged`). */
  packaged: boolean;
  /** True in builds made by the release workflow (KWERRO_RELEASE=1 at build time). */
  release: boolean;
  /** True when the update key's public half is built in. */
  hasUpdateKey: boolean;
  /** True when installed from the Microsoft Store (`process.windowsStore`). */
  windowsStore: boolean;
  platform: NodeJS.Platform;
  /** True when Linux runs the AppImage, which can replace itself. */
  appImage: boolean;
}

/**
 * Whether this build updates itself: only packaged builds made by the release
 * workflow with the update key. Store installs are updated by the Store. deb and
 * rpm installs are found but not replaced: their package manager owns them.
 */
export function updateSupport(build: BuildFacts): UpdateSupport {
  if (!build.packaged) return { supported: false, reason: 'development' };
  if (build.windowsStore) return { supported: false, reason: 'store' };
  if (!build.release || !build.hasUpdateKey) return { supported: false, reason: 'not-a-release' };
  return { supported: true, canInstall: build.platform !== 'linux' || build.appImage };
}
