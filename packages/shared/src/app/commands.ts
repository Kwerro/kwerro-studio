// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/**
 * Kwerro's commands: one list for the keyboard, the application menu, the
 * command palette and the shortcut sheet. Main builds the menu from it and the
 * renderer runs the commands; titles are in the renderer's i18n layer
 * (`command.<id>`) and, for the menu, in `MENU_TITLES` until main has one.
 */

export const COMMAND_IDS = [
  'palette.open',
  'palette.goTo',
  'settings.open',
  'help.shortcuts',
  'help.reportIssue',
  'help.about',
  'connection.new',
  'connection.import',
  'connection.export',
  'session.new',
  'session.open',
  'session.rename',
  'session.delete',
  'tab.close',
  'tab.duplicate',
  'tab.next',
  'tab.previous',
  'tab.go1',
  'tab.go2',
  'tab.go3',
  'tab.go4',
  'tab.go5',
  'tab.go6',
  'tab.go7',
  'tab.go8',
  'tab.go9',
  'area.next',
  'area.previous',
  'view.refresh',
  'query.run',
  'query.runAll',
  'query.explain',
  'query.save',
  'shell.open',
  'server.open',
  'compare.open',
] as const;
export type CommandId = (typeof COMMAND_IDS)[number];
export const CommandIdSchema = z.enum(COMMAND_IDS);

export type Platform = 'mac' | 'windows' | 'linux';

/**
 * A key and its modifiers. `mod` is Cmd on macOS and Ctrl elsewhere; `ctrl` is
 * the Control key itself on every platform. `key` names the physical key as
 * `KeyboardEvent.code` does, without its prefix: `P`, `1`, `Comma`, `F1`, `Tab`.
 */
export interface KeyChord {
  key: string;
  mod?: boolean;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

/** Where a command's keys work: everywhere, or only in an editor (Monaco handles those). */
export type CommandScope = 'global' | 'editor';

export type CommandCategory = 'app' | 'session' | 'tabs' | 'view' | 'query' | 'connection' | 'help';

/** The menus Kwerro builds; macOS adds the app menu, named after the app. */
export type MenuName = 'app' | 'file' | 'edit' | 'view' | 'help';

export interface CommandSpec {
  category: CommandCategory;
  scope: CommandScope;
  /** Default keys; a platform's own list replaces them there. */
  keys?: { all?: KeyChord[]; mac?: KeyChord[]; windows?: KeyChord[]; linux?: KeyChord[] };
  /**
   * Its place in the menu: on macOS `app` items go to the app menu, elsewhere
   * to File. `mac` gives macOS a place of its own, where its guidelines differ.
   */
  menu?: { name: MenuName; group: number; mac?: { name: MenuName; group: number } };
  /** Shown in the palette; false for commands that make no sense there, such as Run. */
  palette?: boolean;
}

const tabKey = (n: number): CommandSpec => ({
  category: 'tabs',
  scope: 'global',
  keys: { all: [{ key: String(n), mod: true }] },
  palette: false,
});

export const COMMANDS: Record<CommandId, CommandSpec> = {
  'palette.open': {
    category: 'app',
    scope: 'global',
    keys: { all: [{ key: 'P', mod: true, shift: true }] },
    menu: { name: 'view', group: 0 },
    palette: false,
  },
  'palette.goTo': {
    category: 'app',
    scope: 'global',
    keys: { all: [{ key: 'P', mod: true }] },
    menu: { name: 'view', group: 0 },
    palette: false,
  },
  'settings.open': {
    category: 'app',
    scope: 'global',
    keys: { all: [{ key: 'Comma', mod: true }] },
    menu: { name: 'app', group: 1 },
  },
  'help.shortcuts': {
    category: 'help',
    scope: 'global',
    keys: { all: [{ key: 'F1' }] },
    menu: { name: 'help', group: 0 },
  },
  'help.reportIssue': { category: 'help', scope: 'global', menu: { name: 'help', group: 1 } },
  // About is the app menu's first item on macOS, and Help's last elsewhere.
  'help.about': {
    category: 'help',
    scope: 'global',
    menu: { name: 'help', group: 2, mac: { name: 'app', group: 0 } },
  },
  'connection.new': {
    category: 'connection',
    scope: 'global',
    keys: { all: [{ key: 'N', mod: true }] },
    menu: { name: 'file', group: 0 },
  },
  'connection.import': {
    category: 'connection',
    scope: 'global',
    menu: { name: 'file', group: 0 },
  },
  'connection.export': {
    category: 'connection',
    scope: 'global',
    menu: { name: 'file', group: 0 },
  },
  // Sessions have no keys of their own: the palette and the File menu reach them.
  'session.new': { category: 'session', scope: 'global', menu: { name: 'file', group: 1 } },
  'session.open': { category: 'session', scope: 'global', menu: { name: 'file', group: 1 } },
  'session.rename': { category: 'session', scope: 'global', menu: { name: 'file', group: 1 } },
  'session.delete': { category: 'session', scope: 'global', menu: { name: 'file', group: 1 } },
  'tab.close': {
    category: 'tabs',
    scope: 'global',
    keys: {
      all: [{ key: 'W', mod: true }],
      windows: [
        { key: 'W', mod: true },
        { key: 'F4', ctrl: true },
      ],
    },
    menu: { name: 'file', group: 3 },
  },
  'tab.duplicate': { category: 'tabs', scope: 'global', menu: { name: 'file', group: 3 } },
  'tab.next': {
    category: 'tabs',
    scope: 'global',
    keys: {
      all: [{ key: 'Tab', ctrl: true }],
      mac: [
        { key: 'Tab', ctrl: true },
        { key: 'BracketRight', mod: true, shift: true },
      ],
    },
    menu: { name: 'view', group: 2 },
  },
  'tab.previous': {
    category: 'tabs',
    scope: 'global',
    keys: {
      all: [{ key: 'Tab', ctrl: true, shift: true }],
      mac: [
        { key: 'Tab', ctrl: true, shift: true },
        { key: 'BracketLeft', mod: true, shift: true },
      ],
    },
    menu: { name: 'view', group: 2 },
  },
  'tab.go1': tabKey(1),
  'tab.go2': tabKey(2),
  'tab.go3': tabKey(3),
  'tab.go4': tabKey(4),
  'tab.go5': tabKey(5),
  'tab.go6': tabKey(6),
  'tab.go7': tabKey(7),
  'tab.go8': tabKey(8),
  'tab.go9': tabKey(9),
  'area.next': {
    category: 'view',
    scope: 'global',
    keys: { all: [{ key: 'F6' }] },
    menu: { name: 'view', group: 3 },
  },
  'area.previous': {
    category: 'view',
    scope: 'global',
    keys: { all: [{ key: 'F6', shift: true }] },
    menu: { name: 'view', group: 3 },
  },
  'view.refresh': {
    category: 'view',
    scope: 'global',
    keys: { all: [{ key: 'F5' }], mac: [{ key: 'R', mod: true }] },
    menu: { name: 'view', group: 1 },
  },
  'query.run': {
    category: 'query',
    scope: 'editor',
    keys: { all: [{ key: 'Enter', mod: true }] },
    palette: false,
  },
  'query.runAll': {
    category: 'query',
    scope: 'editor',
    keys: { all: [{ key: 'Enter', mod: true, shift: true }] },
    palette: false,
  },
  'query.explain': {
    category: 'query',
    scope: 'editor',
    keys: { all: [{ key: 'E', mod: true, shift: true }] },
    palette: false,
  },
  'query.save': {
    category: 'query',
    scope: 'editor',
    keys: { all: [{ key: 'S', mod: true }] },
    palette: false,
  },
  'shell.open': { category: 'connection', scope: 'global', menu: { name: 'file', group: 2 } },
  'server.open': { category: 'connection', scope: 'global', menu: { name: 'file', group: 2 } },
  'compare.open': { category: 'connection', scope: 'global', menu: { name: 'file', group: 2 } },
};

/** The keys a command has on a platform. */
export function commandKeys(id: CommandId, platform: Platform): KeyChord[] {
  const keys = COMMANDS[id].keys;
  return keys?.[platform] ?? keys?.all ?? [];
}
