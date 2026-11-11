// SPDX-License-Identifier: GPL-3.0-or-later

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  IpcChannel,
  IpcEventChannel,
  IpcEventPayload,
  IpcRequest,
  IpcResponse,
} from '@burrowly/shared';
// Zod-free subpaths keep the sandboxed preload bundle small; validation happens in main.
import { BURROWLY_API_KEY, type BurrowlyApi } from '@burrowly/shared/ipc/api';
import { IpcCallError, type IpcResult } from '@burrowly/shared/ipc/result';

/**
 * Calls a contract channel and unwraps the result envelope. Kept private to
 * this module: `ipcRenderer` itself is never exposed to the renderer.
 */
async function invoke<C extends IpcChannel>(
  channel: C,
  request: IpcRequest<C>,
): Promise<IpcResponse<C>> {
  const result = (await ipcRenderer.invoke(channel, request)) as IpcResult<IpcResponse<C>>;
  if (!result.ok) throw new IpcCallError(result.error);
  return result.data;
}

/**
 * Subscribes to a contract event. Only the payload reaches the listener,
 * never the Electron event object (which would leak `sender`).
 */
function subscribe<C extends IpcEventChannel>(
  channel: C,
  listener: (payload: IpcEventPayload<C>) => void,
): () => void {
  const handler = (_event: IpcRendererEvent, payload: unknown) =>
    listener(payload as IpcEventPayload<C>);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const api: BurrowlyApi = {
  app: {
    getInfo: () => invoke('app:get-info', undefined),
    copyText: (request) => invoke('app:copy-text', request),
    onMenuCommand: (listener) => subscribe('app:menu-command', listener),
  },
  system: {
    ping: (request) => invoke('system:ping', request),
  },
  settings: {
    get: () => invoke('settings:get', undefined),
    set: (patch) => invoke('settings:set', patch),
  },
  updates: {
    check: () => invoke('updates:check', undefined),
    download: () => invoke('updates:download', undefined),
    install: (request) => invoke('updates:install', request),
    onStatus: (listener) => subscribe('updates:status', listener),
  },
  crashes: {
    list: () => invoke('crashes:list', undefined),
    delete: (request) => invoke('crashes:delete', request),
  },
  sessions: {
    list: () => invoke('sessions:list', undefined),
    create: () => invoke('sessions:create', undefined),
    open: (request) => invoke('sessions:open', request),
    save: (request) => invoke('sessions:save', request),
    rename: (request) => invoke('sessions:rename', request),
    delete: (request) => invoke('sessions:delete', request),
  },
  compare: {
    start: (request) => invoke('compare:start', request),
    result: (request) => invoke('compare:result', request),
    documents: (request) => invoke('compare:documents', request),
    export: (request) => invoke('compare:export', request),
    onProgress: (listener) => subscribe('compare:progress', listener),
  },
  connections: {
    list: () => invoke('connections:list', undefined),
    save: (request) => invoke('connections:save', request),
    delete: (request) => invoke('connections:delete', request),
    exportFile: (request) => invoke('connections:export', request),
    importFile: () => invoke('connections:import', undefined),
    test: (request) => invoke('connections:test', request),
    cancelTest: (request) => invoke('connections:cancel-test', request),
    connect: (request) => invoke('connections:connect', request),
    disconnect: (request) => invoke('connections:disconnect', request),
    states: () => invoke('connections:states', undefined),
    authSupport: () => invoke('connections:auth-support', undefined),
    onStateChanged: (listener) => subscribe('connections:state-changed', listener),
  },
  dialog: {
    openFile: (request) => invoke('dialog:open-file', request),
  },
  browse: {
    listDatabases: (request) => invoke('browse:list-databases', request),
    listCollections: (request) => invoke('browse:list-collections', request),
    find: (request) => invoke('browse:find', request),
    count: (request) => invoke('browse:count', request),
    cancel: (request) => invoke('browse:cancel', request),
    collectionStats: (request) => invoke('browse:collection-stats', request),
    listIndexes: (request) => invoke('browse:list-indexes', request),
    collectionOptions: (request) => invoke('browse:collection-options', request),
  },
  query: {
    sampleSchema: (request) => invoke('query:sample-schema', request),
    analyzeSchema: (request) => invoke('schema:analyze', request),
    historyList: (request) => invoke('query:history-list', request),
    historyDelete: (request) => invoke('query:history-delete', request),
    savedList: (request) => invoke('query:saved-list', request),
    savedSave: (request) => invoke('query:saved-save', request),
    savedDelete: (request) => invoke('query:saved-delete', request),
  },
  export: {
    start: (request) => invoke('export:start', request),
    cancel: (request) => invoke('export:cancel', request),
    onProgress: (listener) => subscribe('export:progress', listener),
  },
  import: {
    chooseFile: (request) => invoke('import:choose-file', request),
    inspect: (request) => invoke('import:inspect', request),
    preview: (request) => invoke('import:preview', request),
    run: (request) => invoke('import:run', request),
  },
  dump: {
    start: (request) => invoke('dump:start', request),
  },
  restore: {
    choose: (request) => invoke('restore:choose', request),
    preview: (request) => invoke('restore:preview', request),
    run: (request) => invoke('restore:run', request),
  },
  jobs: {
    list: (request) => invoke('jobs:list', request),
    cancel: (request) => invoke('jobs:cancel', request),
    result: (request) => invoke('jobs:result', request),
    onProgress: (listener) => subscribe('jobs:progress', listener),
  },
  edit: {
    targetInfo: (request) => invoke('edit:target-info', request),
    updateDocument: (request) => invoke('edit:update-document', request),
    insertDocument: (request) => invoke('edit:insert-document', request),
    deleteDocument: (request) => invoke('edit:delete-document', request),
    bulkPreview: (request) => invoke('edit:bulk-preview', request),
    bulkRun: (request) => invoke('edit:bulk-run', request),
    pipelinePreview: (request) => invoke('edit:pipeline-preview', request),
    pipelineRun: (request) => invoke('edit:pipeline-run', request),
    scriptPreview: (request) => invoke('edit:script-preview', request),
    scriptRun: (request) => invoke('edit:script-run', request),
    indexPreview: (request) => invoke('edit:index-preview', request),
    indexRun: (request) => invoke('edit:index-run', request),
    killOp: (request) => invoke('edit:kill-op', request),
    gridfsDelete: (request) => invoke('edit:gridfs-delete', request),
    cancel: (request) => invoke('edit:cancel', request),
    undoList: (request) => invoke('edit:undo-list', request),
    undo: (request) => invoke('edit:undo', request),
  },
  script: {
    run: (request) => invoke('script:run', request),
    watchStart: (request) => invoke('script:watch-start', request),
    watchStop: (request) => invoke('script:watch-stop', request),
    onWatchEvents: (listener) => subscribe('script:watch-events', listener),
  },
  gridfs: {
    chooseFile: (request) => invoke('gridfs:choose-file', request),
    upload: (request) => invoke('gridfs:upload', request),
    download: (request) => invoke('gridfs:download', request),
    preview: (request) => invoke('gridfs:preview', request),
  },
  access: {
    users: (request) => invoke('access:users', request),
    roles: (request) => invoke('access:roles', request),
  },
  ops: {
    current: (request) => invoke('ops:current', request),
    serverStatus: (request) => invoke('ops:server-status', request),
  },
  aggregate: {
    preview: (request) => invoke('aggregate:preview', request),
    run: (request) => invoke('aggregate:run', request),
    count: (request) => invoke('aggregate:count', request),
    exportCode: (request) => invoke('aggregate:export-code', request),
    historyList: (request) => invoke('aggregate:history-list', request),
    historyDelete: (request) => invoke('aggregate:history-delete', request),
    savedList: (request) => invoke('aggregate:saved-list', request),
    savedSave: (request) => invoke('aggregate:saved-save', request),
    savedDelete: (request) => invoke('aggregate:saved-delete', request),
  },
  shell: {
    open: (request) => invoke('shell:open', request),
    evaluate: (request) => invoke('shell:evaluate', request),
    stop: (request) => invoke('shell:stop', request),
    restart: (request) => invoke('shell:restart', request),
    close: (request) => invoke('shell:close', request),
    historyList: (request) => invoke('shell:history-list', request),
    historyDelete: (request) => invoke('shell:history-delete', request),
    confirm: (request) => invoke('shell:confirm', request),
    complete: (request) => invoke('shell:complete', request),
    globals: (request) => invoke('shell:globals', request),
    onOutput: (listener) => subscribe('shell:output', listener),
    onConfirmRequest: (listener) => subscribe('shell:confirm-request', listener),
    onStatus: (listener) => subscribe('shell:status', listener),
  },
};

contextBridge.exposeInMainWorld(BURROWLY_API_KEY, api);
