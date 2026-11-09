// SPDX-License-Identifier: GPL-3.0-or-later

import type { Operation } from '@burrowly/shared';

/*
 * Index builds as `$currentOp` shows them (recorded on 8.2.6): the client's
 * `createIndexes` command, which waits, and the build itself, run by the
 * server (`IndexBuildsCoordinatorMongod-N`, no client), which carries a copy
 * of the command with its comment, a phase in `msg` and `progress`. One build
 * is made of either or both; they are matched by comment, else by index names.
 */

export interface IndexBuild {
  /** The indexes it builds. */
  names: string[];
  /** The phase the server reports: `scanning collection`, `inserting keys from external sorter into index`. */
  phase?: string;
  progress?: { done: number; total: number };
  runningMs?: number;
  /**
   * The request id of a build Burrowly started from the index dialog
   * (`burrowly-index:<id>`), which `edit:cancel` stops.
   */
  requestId?: string;
  /** The client's waiting command, which killOp ends to stop a build started elsewhere. */
  command?: Pick<Operation, 'opid' | 'kind' | 'namespace' | 'mine' | 'users'>;
}

const INDEX_COMMENT = /^burrowly-index:(.+)$/;

/** The phase in a build's message, without its repeated prefix and its count. */
export function indexBuildPhase(message: string): string | undefined {
  const phase = message
    .replace(/^Index Build:\s*/, '')
    .split(' Index Build:')[0]
    ?.replace(/:\s*\d+\/\d+.*$/, '')
    .trim();
  return phase || undefined;
}

function commandOf(operation: Operation): { names: string[]; comment?: string } | undefined {
  if (operation.commandName !== 'createIndexes' || !operation.command) return undefined;
  try {
    const parsed = JSON.parse(operation.command) as {
      indexes?: { name?: unknown }[];
      comment?: unknown;
    };
    const names = (parsed.indexes ?? []).flatMap((index) =>
      typeof index.name === 'string' ? [index.name] : [],
    );
    return typeof parsed.comment === 'string' ? { names, comment: parsed.comment } : { names };
  } catch {
    return undefined;
  }
}

/** The builds among a collection's operations, one entry per build. */
export function indexBuilds(operations: readonly Operation[]): IndexBuild[] {
  const builds = new Map<string, IndexBuild>();
  for (const operation of operations) {
    const command = commandOf(operation);
    const building = operation.message?.startsWith('Index Build') === true;
    if (!command && !building) continue;
    const key = command?.comment ?? command?.names.join('\u0000') ?? String(operation.opid);
    const build = builds.get(key) ?? { names: command?.names ?? [] };
    if (build.names.length === 0 && command) build.names = command.names;
    const id = command?.comment?.match(INDEX_COMMENT)?.[1];
    if (id) build.requestId = id;
    if (operation.message) {
      const phase = indexBuildPhase(operation.message);
      if (phase) build.phase = phase;
    }
    if (operation.progress) build.progress = operation.progress;
    if (operation.runningMs !== undefined) {
      build.runningMs = Math.max(build.runningMs ?? 0, operation.runningMs);
    }
    // The client's command, not the server's build, is what killOp ends.
    if (!operation.internal) {
      build.command = {
        opid: operation.opid,
        kind: operation.kind,
        users: operation.users,
        mine: operation.mine,
        ...(operation.namespace !== undefined && { namespace: operation.namespace }),
      };
    }
    builds.set(key, build);
  }
  return [...builds.values()];
}
