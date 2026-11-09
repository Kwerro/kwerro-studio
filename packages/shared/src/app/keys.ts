// SPDX-License-Identifier: GPL-3.0-or-later

import type { KeyChord, Platform } from './commands';

/** What a key event carries that a chord is matched on. */
export interface KeyEventLike {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** `KeyboardEvent.code` of a chord's key: `P` is `KeyP`, `1` is `Digit1`. */
export function keyCode(key: string): string {
  if (/^[A-Z]$/.test(key)) return `Key${key}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return key;
}

/** Whether a key event is the chord, with exactly its modifiers. */
export function chordMatches(chord: KeyChord, event: KeyEventLike, platform: Platform): boolean {
  if (event.code !== keyCode(chord.key)) return false;
  const mod = Boolean(chord.mod);
  const ctrl = Boolean(chord.ctrl);
  const meta = platform === 'mac' ? mod : false;
  const control = platform === 'mac' ? ctrl : mod || ctrl;
  return (
    event.metaKey === meta &&
    event.ctrlKey === control &&
    event.shiftKey === Boolean(chord.shift) &&
    event.altKey === Boolean(chord.alt)
  );
}

const KEY_TEXT: Record<string, string> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  BracketLeft: '[',
  BracketRight: ']',
  Equal: '=',
  Minus: '-',
};

/** How a chord reads: `⇧⌘P` on macOS (Apple's order), `Ctrl+Shift+P` elsewhere. */
export function chordLabel(chord: KeyChord, platform: Platform): string {
  const key = KEY_TEXT[chord.key] ?? chord.key;
  if (platform === 'mac') {
    return [
      chord.ctrl ? '⌃' : '',
      chord.alt ? '⌥' : '',
      chord.shift ? '⇧' : '',
      chord.mod ? '⌘' : '',
      key === 'Tab' ? '⇥' : key === 'Enter' ? '↩' : key,
    ].join('');
  }
  return [
    chord.mod || chord.ctrl ? 'Ctrl' : '',
    chord.alt ? 'Alt' : '',
    chord.shift ? 'Shift' : '',
    key,
  ]
    .filter(Boolean)
    .join('+');
}

/** The chord as an Electron accelerator, for the menu to show it. */
export function chordAccelerator(chord: KeyChord): string {
  const key = KEY_TEXT[chord.key] ?? chord.key;
  return [
    chord.mod ? 'CmdOrCtrl' : '',
    chord.ctrl ? 'Ctrl' : '',
    chord.alt ? 'Alt' : '',
    chord.shift ? 'Shift' : '',
    key === 'Enter' ? 'Return' : key,
  ]
    .filter(Boolean)
    .join('+');
}
