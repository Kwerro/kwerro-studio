// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest';

// The registry reads the platform from the user agent when it loads.
vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' });
const { commandForKey, isCommandEnabled, platform, registerCommand, runCommand } =
  await import('./registry');

const key = (code: string, keys: { ctrl?: boolean; meta?: boolean; shift?: boolean } = {}) => ({
  code,
  ctrlKey: keys.ctrl ?? false,
  metaKey: keys.meta ?? false,
  shiftKey: keys.shift ?? false,
  altKey: false,
});

describe('command registry', () => {
  it('runs the handler registered last, and the one before once it leaves', () => {
    const first = vi.fn();
    const second = vi.fn();
    const undoFirst = registerCommand('tab.close', { run: first, enabled: () => true });
    const undoSecond = registerCommand('tab.close', { run: second, enabled: () => true });
    expect(runCommand('tab.close')).toBe(true);
    expect(second).toHaveBeenCalledOnce();
    undoSecond();
    runCommand('tab.close');
    expect(first).toHaveBeenCalledOnce();
    undoFirst();
    expect(runCommand('tab.close')).toBe(false);
  });

  it('does not run a command that cannot run now', () => {
    const run = vi.fn();
    const undo = registerCommand('connection.new', { run, enabled: () => false });
    expect(isCommandEnabled('connection.new')).toBe(false);
    expect(runCommand('connection.new')).toBe(false);
    expect(run).not.toHaveBeenCalled();
    undo();
  });

  it('knows the platform from the user agent', () => {
    expect(platform).toBe('linux');
  });

  it('finds global commands by their keys, and leaves editor keys to the editor', () => {
    expect(commandForKey(key('KeyP', { ctrl: true, shift: true }), 'linux')).toBe('palette.open');
    expect(commandForKey(key('KeyP', { meta: true, shift: true }), 'mac')).toBe('palette.open');
    expect(commandForKey(key('F4', { ctrl: true }), 'windows')).toBe('tab.close');
    expect(commandForKey(key('F4', { ctrl: true }), 'linux')).toBeUndefined();
    expect(commandForKey(key('Enter', { ctrl: true }), 'linux')).toBeUndefined();
    expect(commandForKey(key('KeyQ'), 'linux')).toBeUndefined();
  });
});
