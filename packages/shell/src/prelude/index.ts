// SPDX-License-Identifier: GPL-3.0-or-later

import { CUT_SHORT, inspect } from './inspect';
import { PRINT_MAX_LENGTH, VALUE_MAX_LENGTH } from './limits';

/*
 * The shell prelude: Burrowly's own code that runs inside QuickJS once, before
 * any user input, and defines the shell's globals. It is bundled into one
 * script at build time.
 *
 * The engine installs a bridge object as `__burrowlyHost`. The prelude keeps
 * it in this closure and removes the global, so user code reaches the host
 * only through the functions defined here. The engine reads `display` back
 * from the bridge to show each input's value.
 *
 * Always call host functions through the bridge (`host.print(…)`), never keep
 * a copy: the engine removes them from the bridge to free them when the shell
 * ends, which only works if nothing else holds them.
 */

interface HostBridge {
  /** Sends one printed line to the output. */
  print(text: string): void;
  /** Set by the prelude: the text for an input's value, or undefined for none. */
  display?: (value: unknown) => string | undefined;
}

declare global {
  var __burrowlyHost: HostBridge | undefined;
}

function line(args: unknown[]): string {
  const limit = PRINT_MAX_LENGTH - CUT_SHORT.length;
  const text = args.map((arg) => inspect(arg, limit)).join(' ');
  return text.length > PRINT_MAX_LENGTH ? `${text.slice(0, limit)}${CUT_SHORT}` : text;
}

function install(host: HostBridge): void {
  const define = (name: string, value: unknown): void => {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  };

  define('print', (...args: unknown[]): void => host.print(line(args)));
  define('printjson', (value: unknown): void => host.print(line([value])));

  host.display = (value: unknown): string | undefined =>
    value === undefined ? undefined : inspect(value, VALUE_MAX_LENGTH - CUT_SHORT.length);
}

const bridge = globalThis.__burrowlyHost;
delete globalThis.__burrowlyHost;
if (bridge) install(bridge);
