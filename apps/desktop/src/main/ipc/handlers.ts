// SPDX-License-Identifier: GPL-3.0-or-later

import type { AppInfo, FilePurpose, IpcChannel } from '@burrowly/shared';
import type { BrowseService } from '../browse/browse-service';
import type { ConnectionService } from '../connections/connection-service';
import type { ConnectionStore } from '../connections/connection-store';
import type { SchemaSampler } from '../query/schema-sampler';
import type { IpcHandler } from './create-handler';

export interface AppInfoSource {
  name: string;
  version: string;
  platform: NodeJS.Platform;
  arch: string;
  versions: { electron?: string; chrome?: string; node: string };
}

function toPlatform(platform: NodeJS.Platform): AppInfo['platform'] {
  return platform === 'darwin' || platform === 'win32' || platform === 'linux' ? platform : 'other';
}

/** The handler for each contract channel. Kept free of Electron imports for testability. */
export function createHandlers(deps: {
  appInfo: AppInfoSource;
  now: () => Date;
  connections: Pick<ConnectionStore, 'list' | 'save' | 'delete'>;
  sessions: Pick<
    ConnectionService,
    'test' | 'cancelTest' | 'connect' | 'disconnect' | 'states' | 'authSupport'
  >;
  /** Shows the native Open dialog; null when cancelled. */
  openFile: (purpose: FilePurpose) => Promise<string | null>;
  browse: Pick<
    BrowseService,
    | 'listDatabases'
    | 'listCollections'
    | 'find'
    | 'count'
    | 'cancel'
    | 'collectionStats'
    | 'listIndexes'
    | 'collectionOptions'
  >;
  schema: Pick<SchemaSampler, 'sample'>;
}): {
  [C in IpcChannel]: IpcHandler<C>;
} {
  return {
    'app:get-info': () => ({
      name: deps.appInfo.name,
      version: deps.appInfo.version,
      platform: toPlatform(deps.appInfo.platform),
      arch: deps.appInfo.arch,
      versions: {
        electron: deps.appInfo.versions.electron ?? 'unknown',
        chrome: deps.appInfo.versions.chrome ?? 'unknown',
        node: deps.appInfo.versions.node,
      },
    }),
    'system:ping': ({ message }) => ({
      message: `pong: ${message}`,
      receivedAt: deps.now().toISOString(),
    }),
    'connections:list': () => deps.connections.list(),
    'connections:save': (request) => deps.connections.save(request),
    'connections:delete': async ({ id }) => {
      await deps.sessions.disconnect(id);
      return deps.connections.delete(id);
    },
    'connections:test': (request) => deps.sessions.test(request),
    'connections:cancel-test': ({ testId }) => deps.sessions.cancelTest(testId),
    'connections:connect': (request) => deps.sessions.connect(request),
    'connections:disconnect': ({ id }) => deps.sessions.disconnect(id),
    'connections:states': () => deps.sessions.states(),
    'connections:auth-support': () => deps.sessions.authSupport(),
    'dialog:open-file': async ({ purpose }) => ({ path: await deps.openFile(purpose) }),
    'browse:list-databases': (request) => deps.browse.listDatabases(request),
    'browse:list-collections': (request) => deps.browse.listCollections(request),
    'browse:find': (request) => deps.browse.find(request),
    'browse:count': (request) => deps.browse.count(request),
    'browse:cancel': ({ requestId }) => deps.browse.cancel(requestId),
    'browse:collection-stats': (request) => deps.browse.collectionStats(request),
    'browse:list-indexes': (request) => deps.browse.listIndexes(request),
    'browse:collection-options': (request) => deps.browse.collectionOptions(request),
    'query:sample-schema': (request) => deps.schema.sample(request),
  };
}
