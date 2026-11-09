// SPDX-License-Identifier: GPL-3.0-or-later

import type { ContributionPoint } from './manifest';

/** A handle returned by every registration; call `dispose` to undo it. */
export interface Disposable {
  dispose(): void;
}

/** Minimal logger handed to plugins. Implementations redact secrets. */
export interface PluginLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface CommandContribution {
  id: string;
  run(...args: unknown[]): unknown;
}

/**
 * A command with what the command palette shows for it. Burrowly's own
 * commands take this shape in the palette too, so the two cannot drift apart.
 */
export interface CommandDescriptor extends CommandContribution {
  title: string;
  /** The group it is listed under, such as "Tabs". */
  category?: string;
  /** Its key as the user's platform writes it, such as `Ctrl+Shift+P` or `⇧⌘P`. */
  keys?: string;
}

/** The services the host offers to a plugin while it is active. */
export interface PluginContext {
  readonly pluginId: string;
  readonly apiVersion: string;
  readonly logger: PluginLogger;
  registerCommand(command: CommandContribution | CommandDescriptor): Disposable;
}

/** The shape of a plugin's `main` module. */
export interface BurrowlyPlugin {
  activate(context: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}

export type { ContributionPoint };
