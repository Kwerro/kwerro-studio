// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  COMMAND_IDS,
  COMMANDS,
  commandKeys,
  type CommandId,
  type KeyChord,
  type Platform,
} from './commands';
import { chordAccelerator, chordLabel, chordMatches, type KeyEventLike } from './keys';

const PLATFORMS: Platform[] = ['mac', 'windows', 'linux'];

const mod = (key: string, more: Partial<KeyChord> = {}): KeyChord => ({ key, mod: true, ...more });

/** Keys the editing roles of the menu (copy, undo, zoom...) and full screen use everywhere. */
const ROLES: KeyChord[] = [
  ...['A', 'C', 'V', 'X', 'Z'].map((key) => mod(key)),
  mod('Z', { shift: true }),
  mod('Equal'),
  mod('Minus'),
  mod('0'),
];

/** Keys the system or the menu's own roles take on each platform, never Burrowly's to use. */
const RESERVED: Record<Platform, KeyChord[]> = {
  mac: [
    ...ROLES,
    ...['H', 'M', 'Q', 'Backquote', 'Space', 'Tab'].map((key) => mod(key)),
    mod('H', { alt: true }),
    mod('W', { shift: true }), // closes the window
    mod('Q', { ctrl: true }),
    mod('F', { ctrl: true }), // full screen
    { key: 'Space', ctrl: true },
    ...['3', '4', '5'].map((key) => mod(key, { shift: true })),
    mod('Escape', { alt: true }),
  ],
  windows: [
    ...ROLES,
    mod('Y'),
    { key: 'F4', alt: true },
    { key: 'Tab', alt: true },
    { key: 'Escape', ctrl: true },
    { key: 'Escape', ctrl: true, shift: true },
    { key: 'Delete', ctrl: true, alt: true },
    { key: 'F11' },
  ],
  linux: [
    ...ROLES,
    { key: 'F4', alt: true },
    { key: 'F2', alt: true },
    { key: 'Tab', alt: true },
    { key: 'T', ctrl: true, alt: true },
    { key: 'L', ctrl: true, alt: true },
    { key: 'Delete', ctrl: true, alt: true },
    ...['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].map((key) => ({
      key,
      ctrl: true,
      alt: true,
    })),
    { key: 'F11' },
  ],
};

/** Keys Monaco binds in the features the editors import: global commands must not use them. */
const MONACO: KeyChord[] = [
  mod('Slash'),
  { key: 'Space', ctrl: true },
  { key: 'Space', ctrl: true, shift: true },
  { key: 'F8' },
  { key: 'F8', shift: true },
  { key: 'M', ctrl: true },
  { key: 'M', ctrl: true, shift: true },
  { key: 'ArrowUp', alt: true },
  { key: 'ArrowDown', alt: true },
];

const same = (platform: Platform) => (a: KeyChord, b: KeyChord) =>
  chordLabel(a, platform) === chordLabel(b, platform);

describe('commands', () => {
  it('gives every command a spec, and none twice', () => {
    expect(Object.keys(COMMANDS).sort()).toEqual([...COMMAND_IDS].sort());
  });

  for (const platform of PLATFORMS) {
    describe(platform, () => {
      const bound = COMMAND_IDS.flatMap((id) =>
        commandKeys(id, platform).map((chord) => ({ id, chord })),
      );

      it('never gives one key to two commands', () => {
        const seen = new Map<string, CommandId>();
        for (const { id, chord } of bound) {
          const label = chordLabel(chord, platform);
          expect(seen.get(label), `${label}: ${id} and ${seen.get(label)}`).toBeUndefined();
          seen.set(label, id);
        }
      });

      it("uses no key the system or the menu's roles take", () => {
        for (const { id, chord } of bound) {
          const taken = RESERVED[platform].find((reserved) => same(platform)(reserved, chord));
          expect(taken, `${id}: ${chordLabel(chord, platform)}`).toBeUndefined();
        }
      });

      it('gives global commands no key Monaco takes in an editor', () => {
        for (const { id, chord } of bound.filter(({ id }) => COMMANDS[id].scope === 'global')) {
          const taken = MONACO.find((reserved) => same(platform)(reserved, chord));
          expect(taken, `${id}: ${chordLabel(chord, platform)}`).toBeUndefined();
        }
      });
    });
  }

  it('closes a tab with Ctrl+F4 too on Windows', () => {
    expect(commandKeys('tab.close', 'windows').map((c) => chordLabel(c, 'windows'))).toEqual([
      'Ctrl+W',
      'Ctrl+F4',
    ]);
    expect(commandKeys('tab.close', 'mac').map((c) => chordLabel(c, 'mac'))).toEqual(['⌘W']);
  });
});

describe('keys', () => {
  const event = (code: string, keys: Partial<KeyEventLike> = {}): KeyEventLike => ({
    code,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...keys,
  });

  it('reads mod as Cmd on macOS and Ctrl elsewhere', () => {
    const palette = mod('P', { shift: true });
    expect(chordMatches(palette, event('KeyP', { metaKey: true, shiftKey: true }), 'mac')).toBe(
      true,
    );
    expect(chordMatches(palette, event('KeyP', { ctrlKey: true, shiftKey: true }), 'mac')).toBe(
      false,
    );
    expect(chordMatches(palette, event('KeyP', { ctrlKey: true, shiftKey: true }), 'windows')).toBe(
      true,
    );
    expect(chordMatches(palette, event('KeyP', { metaKey: true, shiftKey: true }), 'linux')).toBe(
      false,
    );
  });

  it('needs exactly the modifiers of the chord', () => {
    expect(chordMatches(mod('P'), event('KeyP', { ctrlKey: true, shiftKey: true }), 'linux')).toBe(
      false,
    );
    expect(chordMatches({ key: 'F6' }, event('F6', { altKey: true }), 'linux')).toBe(false);
    expect(chordMatches({ key: 'F6' }, event('F6'), 'linux')).toBe(true);
  });

  it('matches the physical key, whatever the layout types', () => {
    expect(chordMatches(mod('1'), event('Digit1', { metaKey: true }), 'mac')).toBe(true);
    expect(chordMatches(mod('Comma'), event('Comma', { ctrlKey: true }), 'windows')).toBe(true);
  });

  it('keeps Control apart from Cmd on macOS', () => {
    const next: KeyChord = { key: 'Tab', ctrl: true };
    expect(chordMatches(next, event('Tab', { ctrlKey: true }), 'mac')).toBe(true);
    expect(chordMatches(next, event('Tab', { metaKey: true }), 'mac')).toBe(false);
  });

  it('labels chords as each platform writes them', () => {
    const palette = mod('P', { shift: true });
    expect(chordLabel(palette, 'mac')).toBe('⇧⌘P');
    expect(chordLabel(palette, 'windows')).toBe('Ctrl+Shift+P');
    expect(chordLabel(mod('Comma'), 'linux')).toBe('Ctrl+,');
    expect(chordLabel({ key: 'Tab', ctrl: true }, 'mac')).toBe('⌃⇥');
  });

  it('writes accelerators Electron reads', () => {
    expect(chordAccelerator(mod('P', { shift: true }))).toBe('CmdOrCtrl+Shift+P');
    expect(chordAccelerator({ key: 'Tab', ctrl: true })).toBe('Ctrl+Tab');
    expect(chordAccelerator(mod('Enter'))).toBe('CmdOrCtrl+Return');
    expect(chordAccelerator({ key: 'BracketRight', mod: true, shift: true })).toBe(
      'CmdOrCtrl+Shift+]',
    );
  });
});
