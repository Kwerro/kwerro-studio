// SPDX-License-Identifier: GPL-3.0-or-later

import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { COMMAND_IDS, COMMANDS, type CommandId, type Platform } from '@kwerro/shared';
import { buildMenuTemplate, type MenuOptions } from './app-menu';

function build(platform: Platform, overrides: Partial<MenuOptions> = {}) {
  const send = vi.fn<(command: CommandId) => void>();
  const template = buildMenuTemplate({
    platform,
    appName: 'Kwerro',
    dev: false,
    send,
    ...overrides,
  });
  return { template, send };
}

/** Every item in the menus, at any depth. */
function items(template: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return template.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? items(item.submenu) : []),
  ]);
}

const submenuOf = (template: MenuItemConstructorOptions[], label: string) =>
  (template.find((menu) => menu.label === label)?.submenu ?? []) as MenuItemConstructorOptions[];

describe('buildMenuTemplate', () => {
  it('has the app menu on macOS, with About, Settings and Quit', () => {
    const { template } = build('mac');
    expect(template.map((menu) => menu.label ?? menu.role)).toEqual([
      'Kwerro',
      'File',
      'Edit',
      'View',
      'windowMenu',
      'Help',
    ]);
    const app = submenuOf(template, 'Kwerro');
    expect(app.map((item) => item.role ?? item.id).filter(Boolean)).toEqual([
      'help.about',
      'settings.open',
      'services',
      'hide',
      'hideOthers',
      'unhide',
      'quit',
    ]);
  });

  it('closes the window with Shift+Cmd+W on macOS, leaving Cmd+W to tabs', () => {
    const close = items(build('mac').template).find((item) => item.role === 'close');
    expect(close?.accelerator).toBe('CmdOrCtrl+Shift+W');
    const tab = items(build('mac').template).find((item) => item.id === 'tab.close');
    expect(tab?.accelerator).toBe('CmdOrCtrl+W');
  });

  it.each<Platform>(['windows', 'linux'])(
    'puts Settings and Exit in File on %s, with no app or window menu',
    (platform) => {
      const { template } = build(platform);
      expect(template.map((menu) => menu.label)).toEqual(['File', 'Edit', 'View', 'Help']);
      const file = submenuOf(template, 'File');
      expect(file.some((item) => item.id === 'settings.open')).toBe(true);
      expect(file.at(-1)).toMatchObject({ role: 'quit', label: 'Exit' });
      expect(submenuOf(template, 'Help').at(-1)).toMatchObject({ id: 'help.about' });
      expect(items(template).some((item) => item.role === 'close')).toBe(false);
    },
  );

  it.each<Platform>(['mac', 'windows', 'linux'])(
    'lists each menu command once on %s, showing its key without taking it',
    (platform) => {
      const { template, send } = build(platform);
      const commands = items(template).filter((item) => COMMAND_IDS.includes(item.id as CommandId));
      const expected = COMMAND_IDS.filter((id) => COMMANDS[id].menu);
      expect(commands.map((item) => item.id).sort()).toEqual([...expected].sort());
      for (const item of commands) {
        if (item.accelerator) expect(item.registerAccelerator).toBe(false);
      }
      const settings = commands.find((item) => item.id === 'settings.open');
      (settings?.click as () => void)();
      expect(send).toHaveBeenCalledWith('settings.open');
    },
  );

  it('offers reload and the developer tools only in development', () => {
    const roles = (dev: boolean) =>
      items(build('linux', { dev }).template).map((item) => item.role);
    expect(roles(false)).not.toContain('toggleDevTools');
    expect(roles(false)).not.toContain('reload');
    expect(roles(true)).toEqual(
      expect.arrayContaining(['reload', 'forceReload', 'toggleDevTools']),
    );
  });

  it('keeps the editing roles, so copy and paste work in every field', () => {
    const roles = items(build('mac').template).map((item) => item.role);
    expect(roles).toEqual(
      expect.arrayContaining(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']),
    );
  });
});
