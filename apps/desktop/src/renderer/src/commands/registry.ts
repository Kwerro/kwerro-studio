// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useLayoutEffect, useRef } from 'react';
import {
  COMMAND_IDS,
  COMMANDS,
  chordMatches,
  commandKeys,
  type CommandId,
  type KeyEventLike,
  type Platform,
} from '@burrowly/shared';

/**
 * What runs each command. Components register while they are mounted; the
 * last one registered wins, so the tab in front answers for "its" commands.
 * The keyboard, the application menu and the command palette all run
 * commands through here.
 */
interface CommandHandler {
  run: () => void;
  enabled: () => boolean;
}

const handlers = new Map<CommandId, CommandHandler[]>();

/** Registers what runs a command; call the result to take it back. */
export function registerCommand(id: CommandId, handler: CommandHandler): () => void {
  const list = handlers.get(id) ?? [];
  list.push(handler);
  handlers.set(id, list);
  return () => {
    const current = handlers.get(id) ?? [];
    const at = current.lastIndexOf(handler);
    if (at >= 0) current.splice(at, 1);
  };
}

function handlerOf(id: CommandId): CommandHandler | undefined {
  const list = handlers.get(id);
  return list?.[list.length - 1];
}

/** Whether a command can run now. */
export function isCommandEnabled(id: CommandId): boolean {
  return handlerOf(id)?.enabled() ?? false;
}

/** Runs a command if it can run now; says whether it ran. */
export function runCommand(id: CommandId): boolean {
  const handler = handlerOf(id);
  if (!handler?.enabled()) return false;
  handler.run();
  return true;
}

/** Registers a command's handler while the component is mounted. */
export function useCommand(id: CommandId, run: () => void, enabled = true): void {
  const latest = useRef({ run, enabled });
  useLayoutEffect(() => {
    latest.current = { run, enabled };
  });
  useEffect(
    () =>
      registerCommand(id, {
        run: () => latest.current.run(),
        enabled: () => latest.current.enabled,
      }),
    [id],
  );
}

/** The platform the renderer runs on, for its keys and how they are written. */
export const platform: Platform = /Macintosh|Mac OS X/.test(navigator.userAgent)
  ? 'mac'
  : /Windows/.test(navigator.userAgent)
    ? 'windows'
    : 'linux';

/** The global command a key press is, if any. Editor commands are Monaco's own. */
export function commandForKey(event: KeyEventLike, on: Platform = platform): CommandId | undefined {
  return COMMAND_IDS.find(
    (id) =>
      COMMANDS[id].scope === 'global' &&
      commandKeys(id, on).some((chord) => chordMatches(chord, event, on)),
  );
}

/** Something modal is open (a dialog or a menu): its keys are its own. */
function modalOpen(): boolean {
  return document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null;
}

/**
 * Runs global commands from the keyboard. Keys an editor or a control already
 * handled (`defaultPrevented`) are left alone, and so is everything while a
 * dialog or a menu is open.
 */
export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || modalOpen()) return;
      const id = commandForKey(event);
      if (id && runCommand(id)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
