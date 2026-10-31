// SPDX-License-Identifier: GPL-3.0-or-later

import type * as MonacoSetupModule from './monaco-setup';

type MonacoSetup = typeof MonacoSetupModule;

let loading: Promise<MonacoSetup> | undefined;

/**
 * Loads Monaco once, as its own chunk, so the window and the first page of
 * documents never wait for the editor. Later calls share the same promise.
 */
export function loadMonaco(): Promise<MonacoSetup> {
  loading ??= import('./monaco-setup');
  return loading;
}
