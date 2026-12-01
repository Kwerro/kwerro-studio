// SPDX-License-Identifier: GPL-3.0-or-later

import type { MenuItemConstructorOptions } from 'electron';
import {
  COMMAND_IDS,
  COMMAND_TITLES,
  COMMANDS,
  chordAccelerator,
  commandKeys,
  type CommandId,
  type MenuName,
  type Platform,
} from '@kwerro/shared';
import { MENU_TEXT } from './menu-text';

export interface MenuOptions {
  platform: Platform;
  appName: string;
  /** Unpackaged builds add Reload and the developer tools. */
  dev: boolean;
  /** Sends a command to the renderer, which runs it. */
  send: (command: CommandId) => void;
}

const separator: MenuItemConstructorOptions = { type: 'separator' };

/**
 * A command as a menu item. The menu shows the command's key but does not take
 * it (`registerAccelerator: false`): the page handles keys, so a key an editor
 * uses is never stolen by the menu.
 */
function commandItem(id: CommandId, options: MenuOptions): MenuItemConstructorOptions {
  const [chord] = commandKeys(id, options.platform);
  return {
    id,
    label: COMMAND_TITLES[id],
    ...(chord && { accelerator: chordAccelerator(chord), registerAccelerator: false }),
    click: () => options.send(id),
  };
}

/** The menu's commands, in groups split by separators, in the order of COMMAND_IDS. */
function commandsOf(menu: MenuName, options: MenuOptions): MenuItemConstructorOptions[] {
  const groups = new Map<number, CommandId[]>();
  for (const id of COMMAND_IDS) {
    const menuPlace = COMMANDS[id].menu;
    if (!menuPlace) continue;
    const place = (options.platform === 'mac' && menuPlace.mac) || menuPlace;
    // Outside macOS there is no app menu: its commands go to File.
    const name = place.name === 'app' && options.platform !== 'mac' ? 'file' : place.name;
    if (name !== menu) continue;
    groups.set(place.group, [...(groups.get(place.group) ?? []), id]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([, ids], index) => [
      ...(index > 0 ? [separator] : []),
      ...ids.map((id) => commandItem(id, options)),
    ]);
}

/** Kwerro's application menu, laid out as each platform's guidelines ask. */
export function buildMenuTemplate(options: MenuOptions): MenuItemConstructorOptions[] {
  const mac = options.platform === 'mac';
  const text = MENU_TEXT;
  const appMenu: MenuItemConstructorOptions = {
    label: options.appName,
    submenu: [
      // Kwerro's own About (help.about) comes first: it shows the build and the notices.
      ...commandsOf('app', options),
      separator,
      { role: 'services' },
      separator,
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      separator,
      { role: 'quit' },
    ],
  };
  const file: MenuItemConstructorOptions = {
    label: text.file,
    submenu: [
      ...commandsOf('file', options),
      separator,
      // Cmd+W closes a tab, as in other tabbed apps; the window closes with Shift.
      mac
        ? { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' }
        : { role: 'quit', label: text.exit },
    ],
  };
  const edit: MenuItemConstructorOptions = {
    label: text.edit,
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      separator,
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'delete' },
      separator,
      { role: 'selectAll' },
    ],
  };
  const view: MenuItemConstructorOptions = {
    label: text.view,
    submenu: [
      ...commandsOf('view', options),
      separator,
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      separator,
      { role: 'togglefullscreen' },
      ...(options.dev
        ? [
            separator,
            { role: 'reload' as const },
            { role: 'forceReload' as const },
            { role: 'toggleDevTools' as const },
          ]
        : []),
    ],
  };
  const help: MenuItemConstructorOptions = {
    role: 'help',
    label: text.help,
    submenu: commandsOf('help', options),
  };
  return [
    ...(mac ? [appMenu] : []),
    file,
    edit,
    view,
    ...(mac ? [{ role: 'windowMenu' as const }] : []),
    help,
  ];
}
