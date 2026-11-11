// SPDX-License-Identifier: GPL-3.0-or-later

import type {
  AppInfo,
  ExportFormat,
  FilePurpose,
  IpcChannel,
  IpcParsedRequest,
  PipelineExportCodeResponse,
} from '@burrowly/shared';
import type { AggregateService } from '../aggregate/aggregate-service';
import type { PipelineStore } from '../aggregate/pipeline-store';
import type { BrowseService } from '../browse/browse-service';
import type { ConnectionService } from '../connections/connection-service';
import type { ConnectionFiles } from '../connections/connection-files';
import type { ConnectionStore } from '../connections/connection-store';
import type { WriteService } from '../edit/write-service';
import type { Exporter } from '../query/exporter';
import type { QueryStore } from '../query/query-store';
import type { AccessService } from '../ops/access-service';
import type { GridfsService } from '../transfer/gridfs-service';
import type { OpsService } from '../ops/ops-service';
import type { SchemaAnalysisService } from '../query/schema-analysis';
import type { SchemaSampler } from '../query/schema-sampler';
import type { ScriptRunner } from '../script/script-runner';
import type { WatchService } from '../script/watch-service';
import type { PasswordPrompts } from '../shell/password-prompts';
import type { ShellHistory } from '../shell/shell-history';
import type { ShellService } from '../shell/shell-service';
import type { DumpService } from '../transfer/dump-service';
import type { ImportService } from '../transfer/import-service';
import type { RestoreService } from '../transfer/restore-service';
import type { JobRunner } from '../transfer/job-runner';
import type { CrashStore } from '../crashes/crash-store';
import type { UpdateService } from '../updates/update-service';
import type { CompareService } from '../compare/compare-service';
import type { SessionStore } from '../sessions/session-store';
import type { SettingsStore } from '../settings/settings-store';
import type { Logger } from '../logger';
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
  /** Writes plain text to the system clipboard. */
  writeClipboard: (text: string) => void | Promise<void>;
  now: () => Date;
  settings: Pick<SettingsStore, 'get' | 'set'>;
  crashes: Pick<CrashStore, 'list' | 'delete'>;
  /** Named query sessions (not the live connections, which are `sessions`). */
  querySessions: Pick<
    SessionStore,
    'list' | 'create' | 'open' | 'save' | 'setName' | 'delete' | 'deleteConnection'
  >;
  compare: Pick<CompareService, 'start' | 'result' | 'documents' | 'export'>;
  updates: Pick<UpdateService, 'check' | 'download' | 'install'>;
  connections: Pick<ConnectionStore, 'list' | 'save' | 'delete'>;
  /** Connection files: export and import, with main's file dialogs. */
  connectionFiles: Pick<ConnectionFiles, 'export' | 'import'>;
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
  schemaAnalysis: Pick<SchemaAnalysisService, 'analyze'>;
  ops: Pick<OpsService, 'current' | 'serverStatus'>;
  access: Pick<AccessService, 'users' | 'roles'>;
  gridfs: Pick<GridfsService, 'chooseFile' | 'upload' | 'download' | 'preview'>;
  queries: Pick<
    QueryStore,
    | 'record'
    | 'listHistory'
    | 'deleteHistory'
    | 'clearConnectionHistory'
    | 'listSaved'
    | 'save'
    | 'deleteSaved'
    | 'deleteConnection'
  >;
  /** Shows the native Save dialog for an export; null when cancelled. */
  saveExportFile: (collection: string, format: ExportFormat) => Promise<string | null>;
  exporter: Pick<Exporter, 'export' | 'cancel'>;
  imports: Pick<ImportService, 'chooseFile' | 'inspect' | 'preview' | 'run'>;
  dumps: Pick<DumpService, 'start'>;
  restores: Pick<RestoreService, 'choose' | 'preview' | 'run'>;
  jobs: Pick<JobRunner, 'list' | 'cancel' | 'result'>;
  scripts: Pick<ScriptRunner, 'run' | 'historyRef'>;
  watches: Pick<WatchService, 'start' | 'stop'>;
  writes: Pick<
    WriteService,
    | 'targetInfo'
    | 'updateDocument'
    | 'insertDocument'
    | 'deleteDocument'
    | 'bulkPreview'
    | 'bulkRun'
    | 'pipelinePreview'
    | 'pipelineRun'
    | 'scriptPreview'
    | 'scriptRun'
    | 'indexPreview'
    | 'indexRun'
    | 'killOp'
    | 'gridfsDelete'
    | 'cancel'
    | 'undoList'
    | 'undo'
    | 'forgetConnection'
  >;
  aggregate: Pick<AggregateService, 'preview' | 'run' | 'count'>;
  pipelines: Pick<
    PipelineStore,
    | 'record'
    | 'listHistory'
    | 'deleteHistory'
    | 'clearConnectionHistory'
    | 'listSaved'
    | 'save'
    | 'deleteSaved'
    | 'deleteConnection'
  >;
  /** Copies or saves a pipeline as code; main picks the file. */
  exportCode: (
    request: IpcParsedRequest<'aggregate:export-code'>,
  ) => Promise<PipelineExportCodeResponse>;
  shells: Pick<
    ShellService,
    'open' | 'evaluate' | 'stop' | 'restart' | 'close' | 'answerConfirm' | 'complete' | 'globals'
  >;
  shellHistory: Pick<ShellHistory, 'list' | 'delete' | 'forgetConnection'>;
  passwordPrompts: Pick<PasswordPrompts, 'answer'>;
  logger: Logger;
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
    'app:copy-text': async ({ text }) => {
      await deps.writeClipboard(text);
      return { copied: true as const };
    },
    'system:ping': ({ message }) => ({
      message: `pong: ${message}`,
      receivedAt: deps.now().toISOString(),
    }),
    'settings:get': () => deps.settings.get(),
    'settings:set': (patch) => deps.settings.set(patch),
    'updates:check': () => deps.updates.check(),
    'updates:download': () => deps.updates.download(),
    'updates:install': (request) => deps.updates.install(request),
    'crashes:list': () => deps.crashes.list(),
    'crashes:delete': (request) => deps.crashes.delete(request),
    'sessions:list': () => deps.querySessions.list(),
    'sessions:create': () => deps.querySessions.create(),
    'sessions:open': ({ id }) => deps.querySessions.open(id),
    'sessions:save': ({ id, snapshot }) => deps.querySessions.save(id, snapshot),
    'sessions:rename': ({ id, name }) => deps.querySessions.setName(id, name),
    'sessions:delete': ({ id }) => deps.querySessions.delete(id),
    'compare:start': (request) => deps.compare.start(request),
    'compare:result': (request) => deps.compare.result(request),
    'compare:documents': ({ compareId, id }) => deps.compare.documents(compareId, id),
    'compare:export': ({ compareId }) => deps.compare.export(compareId),
    'connections:list': () => deps.connections.list(),
    'connections:export': (request) => deps.connectionFiles.export(request),
    'connections:import': () => deps.connectionFiles.import(),
    'connections:save': async (request) => {
      const saved = await deps.connections.save(request);
      // Switching history off forgets what was kept.
      if (!saved.profile.rememberHistory) {
        await deps.queries.clearConnectionHistory(saved.profile.id);
        await deps.pipelines.clearConnectionHistory(saved.profile.id);
        await deps.shellHistory.forgetConnection(saved.profile.id);
      }
      return saved;
    },
    'connections:delete': async ({ id }) => {
      await deps.sessions.disconnect(id);
      deps.writes.forgetConnection(id);
      const result = await deps.connections.delete(id);
      await deps.queries.deleteConnection(id);
      await deps.pipelines.deleteConnection(id);
      await deps.shellHistory.forgetConnection(id);
      await deps.querySessions.deleteConnection(id);
      return result;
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
    'browse:find': async ({ recordHistory, ...request }) => {
      const page = await deps.browse.find(request);
      if (recordHistory) {
        // The page is read either way; a history that cannot be written must not hide it.
        await deps.queries.record(request, recordHistory).catch((error: unknown) => {
          deps.logger.warn('queries.history_not_recorded', {
            code: (error as NodeJS.ErrnoException).code ?? 'unknown',
          });
        });
      }
      return page;
    },
    'browse:count': (request) => deps.browse.count(request),
    'browse:cancel': ({ requestId }) => deps.browse.cancel(requestId),
    'browse:collection-stats': (request) => deps.browse.collectionStats(request),
    'browse:list-indexes': (request) => deps.browse.listIndexes(request),
    'browse:collection-options': (request) => deps.browse.collectionOptions(request),
    'query:sample-schema': (request) => deps.schema.sample(request),
    'schema:analyze': (request) => deps.schemaAnalysis.analyze(request),
    'ops:current': (request) => deps.ops.current(request),
    'access:users': (request) => deps.access.users(request),
    'gridfs:choose-file': () => deps.gridfs.chooseFile(),
    'gridfs:upload': (request) => deps.gridfs.upload(request),
    'gridfs:download': (request) => deps.gridfs.download(request),
    'gridfs:preview': (request) => deps.gridfs.preview(request),
    'access:roles': (request) => deps.access.roles(request),
    'ops:server-status': (request) => deps.ops.serverStatus(request),
    'query:history-list': (request) => deps.queries.listHistory(request),
    'query:history-delete': (request) => deps.queries.deleteHistory(request),
    'query:saved-list': (request) => deps.queries.listSaved(request),
    'query:saved-save': (request) => deps.queries.save(request),
    'query:saved-delete': ({ id }) => deps.queries.deleteSaved(id),
    'script:run': async ({ recordHistory, ...request }) => {
      const result = await deps.scripts.run(request);
      if (recordHistory) {
        // The result is read either way; a history that cannot be written must not hide it.
        const ref = deps.scripts.historyRef(request);
        await deps.queries
          .record(ref, { mode: 'script', script: request.statement })
          .catch((error: unknown) => {
            deps.logger.warn('queries.history_not_recorded', {
              code: (error as NodeJS.ErrnoException).code ?? 'unknown',
            });
          });
      }
      return result;
    },
    'script:watch-start': async ({ recordHistory, ...request }) => {
      const started = await deps.watches.start(request);
      if (recordHistory) {
        // The stream is open either way; a history that cannot be written must not close it.
        const ref = deps.scripts.historyRef({ ...request, requestId: started.streamId });
        await deps.queries
          .record(ref, { mode: 'script', script: request.statement })
          .catch((error: unknown) => {
            deps.logger.warn('queries.history_not_recorded', {
              code: (error as NodeJS.ErrnoException).code ?? 'unknown',
            });
          });
      }
      return started;
    },
    'script:watch-stop': ({ streamId }) => deps.watches.stop(streamId),
    'export:start': async (request) => {
      const path = await deps.saveExportFile(request.collection, request.format);
      if (!path) return { path: null, documents: 0 };
      return deps.exporter.export(request, path);
    },
    'export:cancel': ({ exportId }) => deps.exporter.cancel(exportId),
    'dump:start': (request) => deps.dumps.start(request),
    'restore:choose': (request) => deps.restores.choose(request),
    'restore:preview': (request) => deps.restores.preview(request),
    'restore:run': (request) => deps.restores.run(request),
    'jobs:list': () => ({ jobs: deps.jobs.list() }),
    'import:choose-file': () => deps.imports.chooseFile(),
    'import:inspect': (request) => deps.imports.inspect(request),
    'import:preview': (request) => deps.imports.preview(request),
    'import:run': (request) => deps.imports.run(request),
    'jobs:cancel': ({ jobId }) => deps.jobs.cancel(jobId),
    'jobs:result': ({ jobId }) => deps.jobs.result(jobId),
    'edit:target-info': (request) => deps.writes.targetInfo(request),
    'edit:update-document': (request) => deps.writes.updateDocument(request),
    'edit:insert-document': (request) => deps.writes.insertDocument(request),
    'edit:delete-document': (request) => deps.writes.deleteDocument(request),
    'edit:bulk-preview': (request) => deps.writes.bulkPreview(request),
    'edit:bulk-run': (request) => deps.writes.bulkRun(request),
    'edit:pipeline-preview': (request) => deps.writes.pipelinePreview(request),
    'edit:pipeline-run': (request) => deps.writes.pipelineRun(request),
    'edit:kill-op': (request) => deps.writes.killOp(request),
    'edit:gridfs-delete': (request) => deps.writes.gridfsDelete(request),
    'edit:index-preview': (request) => deps.writes.indexPreview(request),
    'edit:index-run': (request) => deps.writes.indexRun(request),
    'edit:script-preview': (request) => deps.writes.scriptPreview(request),
    'edit:script-run': async (request) => {
      const { response, history } = await deps.writes.scriptRun(request);
      // Recorded only once the write has run; a history that cannot be written must not hide it.
      await deps.queries
        .record(history.ref, { mode: 'script', script: history.statement })
        .catch((error: unknown) => {
          deps.logger.warn('queries.history_not_recorded', {
            code: (error as NodeJS.ErrnoException).code ?? 'unknown',
          });
        });
      return response;
    },
    'edit:cancel': ({ requestId }) => deps.writes.cancel(requestId),
    'edit:undo-list': ({ connectionId }) => deps.writes.undoList(connectionId),
    'edit:undo': ({ undoId }) => deps.writes.undo(undoId),
    'aggregate:preview': (request) => deps.aggregate.preview(request),
    'aggregate:run': async ({ recordHistory, ...request }) => {
      const page = await deps.aggregate.run(request);
      if (recordHistory !== undefined) {
        // The page is read either way; a history that cannot be written must not hide it.
        // A Script statement is kept with the other statements of Script mode.
        const recorded = request.script
          ? deps.queries.record(request, { mode: 'script', script: request.script })
          : deps.pipelines.record(request, recordHistory);
        await recorded.catch((error: unknown) => {
          deps.logger.warn(
            request.script ? 'queries.history_not_recorded' : 'pipelines.history_not_recorded',
            { code: (error as NodeJS.ErrnoException).code ?? 'unknown' },
          );
        });
      }
      return page;
    },
    'aggregate:count': (request) => deps.aggregate.count(request),
    'aggregate:export-code': (request) => deps.exportCode(request),
    'aggregate:history-list': (request) => deps.pipelines.listHistory(request),
    'aggregate:history-delete': (request) => deps.pipelines.deleteHistory(request),
    'aggregate:saved-list': (request) => deps.pipelines.listSaved(request),
    'aggregate:saved-save': (request) => deps.pipelines.save(request),
    'aggregate:saved-delete': ({ id }) => deps.pipelines.deleteSaved(id),
    'shell:open': (request) => deps.shells.open(request),
    'shell:evaluate': (request) => deps.shells.evaluate(request),
    'shell:stop': ({ shellId }) => deps.shells.stop(shellId),
    'shell:restart': ({ shellId }) => deps.shells.restart(shellId),
    'shell:close': ({ shellId }) => deps.shells.close(shellId),
    'shell:history-list': (request) => deps.shellHistory.list(request),
    'shell:history-delete': (request) => deps.shellHistory.delete(request),
    'shell:confirm': (request) => deps.shells.answerConfirm(request),
    'shell:complete': (request) => deps.shells.complete(request),
    'shell:globals': (request) => deps.shells.globals(request),
    'shell-password:answer': ({ password }) => deps.passwordPrompts.answer(password),
  };
}
