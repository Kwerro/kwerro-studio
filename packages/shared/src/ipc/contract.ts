// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CommandIdSchema } from '../app/commands';
import { CrashDeleteRequestSchema, CrashListResponseSchema } from '../app/crashes';
import { SettingsPatchSchema, SettingsSchema } from '../app/settings';
import {
  CompareDocumentsRequestSchema,
  CompareDocumentsResponseSchema,
  CompareExportRequestSchema,
  CompareExportResponseSchema,
  CompareProgressSchema,
  CompareResultRequestSchema,
  CompareResultResponseSchema,
  CompareStartRequestSchema,
  CompareStartResponseSchema,
} from '../compare/compare';
import {
  SessionCreateResponseSchema,
  SessionDeleteRequestSchema,
  SessionDeleteResponseSchema,
  SessionListResponseSchema,
  SessionOpenRequestSchema,
  SessionOpenResponseSchema,
  SessionRenameRequestSchema,
  SessionRenameResponseSchema,
  SessionSaveRequestSchema,
  SessionSaveResponseSchema,
} from '../sessions/ipc';
import {
  UpdateInstallRequestSchema,
  UpdateInstallResponseSchema,
  UpdateStatusSchema,
} from '../app/updates';
import {
  CollectionOptionsRequestSchema,
  CollectionOptionsResponseSchema,
  CollectionStatsRequestSchema,
  CollectionStatsResponseSchema,
  ListIndexesRequestSchema,
  ListIndexesResponseSchema,
} from '../browse/collection-info';
import {
  CancelRequestSchema,
  CancelResponseSchema,
  CountDocumentsRequestSchema,
  CountDocumentsResponseSchema,
  FindDocumentsRequestSchema,
  FindDocumentsResponseSchema,
} from '../browse/documents';
import {
  ListCollectionsRequestSchema,
  ListCollectionsResponseSchema,
  ListDatabasesRequestSchema,
  ListDatabasesResponseSchema,
} from '../browse/namespaces';
import {
  ExportCancelRequestSchema,
  ExportProgressSchema,
  ExportRequestSchema,
  ExportResponseSchema,
} from '../query/export';
import { ScriptRunRequestSchema, ScriptRunResponseSchema } from '../query/script';
import {
  WatchEventsSchema,
  WatchStartRequestSchema,
  WatchStartResponseSchema,
  WatchStopRequestSchema,
  WatchStopResponseSchema,
} from '../query/watch';
import {
  CollectionRefSchema,
  DeletedCountSchema,
  HistoryDeleteRequestSchema,
  HistoryListResponseSchema,
  SavedDeleteRequestSchema,
  SavedListResponseSchema,
  SavedQuerySchema,
  SaveQueryRequestSchema,
} from '../query/history';
import {
  DeleteDocumentRequestSchema,
  DeleteDocumentResponseSchema,
  InsertDocumentRequestSchema,
  InsertDocumentResponseSchema,
  UpdateDocumentRequestSchema,
  UpdateDocumentResponseSchema,
} from '../edit/documents';
import {
  BulkPreviewRequestSchema,
  BulkPreviewResponseSchema,
  BulkRunRequestSchema,
  BulkRunResponseSchema,
  EditCancelRequestSchema,
} from '../edit/bulk';
import { EditTargetRequestSchema, EditTargetResponseSchema } from '../edit/target';
import {
  CurrentOpsRequestSchema,
  CurrentOpsResponseSchema,
  KillOpRequestSchema,
  KillOpResponseSchema,
} from '../ops/current-ops';
import { ServerStatusRequestSchema, ServerStatusResponseSchema } from '../ops/server-status';
import {
  GridfsChooseFileRequestSchema,
  GridfsChooseFileResponseSchema,
  GridfsDeleteRequestSchema,
  GridfsDeleteResponseSchema,
  GridfsDownloadRequestSchema,
  GridfsJobResponseSchema,
  GridfsPreviewRequestSchema,
  GridfsPreviewResponseSchema,
  GridfsUploadRequestSchema,
} from '../transfer/gridfs';
import {
  RolesRequestSchema,
  RolesResponseSchema,
  UsersRequestSchema,
  UsersResponseSchema,
} from '../ops/access';
import {
  IndexPreviewRequestSchema,
  IndexPreviewResponseSchema,
  IndexRunRequestSchema,
  IndexRunResponseSchema,
} from '../edit/indexes';
import {
  UndoListRequestSchema,
  UndoListResponseSchema,
  UndoRequestSchema,
  UndoResponseSchema,
} from '../edit/undo';
import {
  SampleSchemaRequestSchema,
  SampleSchemaResponseSchema,
  SchemaAnalysisRequestSchema,
  SchemaAnalysisResponseSchema,
} from '../query/schema';
import { PipelinePreviewRequestSchema, PipelinePreviewResponseSchema } from '../aggregate/preview';
import {
  PipelineWritePreviewRequestSchema,
  PipelineWritePreviewResponseSchema,
  PipelineWriteRunRequestSchema,
  PipelineWriteRunResponseSchema,
} from '../edit/pipeline';
import {
  ScriptWritePreviewRequestSchema,
  ScriptWritePreviewResponseSchema,
  ScriptWriteRunRequestSchema,
  ScriptWriteRunResponseSchema,
} from '../edit/script';
import {
  PipelineCountRequestSchema,
  PipelineCountResponseSchema,
  PipelineRunRequestSchema,
  PipelineRunResponseSchema,
} from '../aggregate/run';
import {
  PipelineHistoryListResponseSchema,
  SavedPipelineListResponseSchema,
  SavedPipelineSchema,
  SavePipelineRequestSchema,
} from '../aggregate/library';
import {
  PipelineExportCodeRequestSchema,
  PipelineExportCodeResponseSchema,
} from '../aggregate/export-code';
import {
  ShellCloseResponseSchema,
  ShellCompleteRequestSchema,
  ShellCompleteResponseSchema,
  ShellConfirmAnswerSchema,
  ShellConfirmRequestSchema,
  ShellConfirmResponseSchema,
  ShellGlobalsRequestSchema,
  ShellGlobalsResponseSchema,
  ShellPasswordAnswerSchema,
  ShellPasswordResponseSchema,
  ShellEvaluateRequestSchema,
  ShellEvaluateResponseSchema,
  ShellHistoryDeleteRequestSchema,
  ShellHistoryListResponseSchema,
  ShellIdRequestSchema,
  ShellOpenRequestSchema,
  ShellOpenResponseSchema,
  ShellOutputSchema,
  ShellRefSchema,
  ShellStatusEventSchema,
  ShellStopResponseSchema,
} from '../shell/ipc';
import {
  ConnectionDraftSchema,
  SecretUpdatesSchema,
  StoredConnectionSchema,
  secretStorageStatuses,
} from '../connections/profile';
import {
  ConnectionExportRequestSchema,
  ConnectionExportResponseSchema,
  ConnectionImportRequestSchema,
  ConnectionImportResponseSchema,
} from '../connections/files';
import {
  AuthSupportSchema,
  ConnectionStateSchema,
  TestConnectionRequestSchema,
  TestConnectionResultSchema,
} from '../connections/status';
import {
  JobCancelRequestSchema,
  JobInfoSchema,
  JobListRequestSchema,
  JobListResponseSchema,
  JobResultRequestSchema,
  JobResultResponseSchema,
} from '../transfer/jobs';
import {
  ImportChooseFileRequestSchema,
  ImportChooseFileResponseSchema,
  ImportInspectRequestSchema,
  ImportInspectResponseSchema,
  ImportPreviewRequestSchema,
  ImportPreviewResponseSchema,
  ImportRunRequestSchema,
  ImportRunResponseSchema,
} from '../transfer/imports';
import { DumpRequestSchema, DumpResponseSchema } from '../transfer/dumps';
import {
  RestoreChooseRequestSchema,
  RestoreChooseResponseSchema,
  RestorePreviewRequestSchema,
  RestorePreviewResponseSchema,
  RestoreRunRequestSchema,
  RestoreRunResponseSchema,
} from '../transfer/restores';

/**
 * The typed IPC contract: the single source of truth for every message that
 * crosses the renderer/main boundary. Each channel declares a Zod schema for
 * its request payload and its response payload. The main process validates
 * every request against `request` before running a handler, and validates
 * the handler's result against `response` before replying.
 */

/** The most text one copy puts on the clipboard: a large document as Extended JSON. */
export const COPY_TEXT_MAX_LENGTH = 16 * 1024 * 1024;

/** Text for main to put on the clipboard; the renderer has no clipboard permission. */
export const CopyTextRequestSchema = z.strictObject({
  text: z.string().max(COPY_TEXT_MAX_LENGTH),
});
export type CopyTextRequest = z.infer<typeof CopyTextRequestSchema>;

export const CopyTextResponseSchema = z.object({ copied: z.literal(true) });
export type CopyTextResponse = z.infer<typeof CopyTextResponseSchema>;

export const AppInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  platform: z.enum(['darwin', 'win32', 'linux', 'other']),
  arch: z.string(),
  versions: z.object({
    electron: z.string(),
    chrome: z.string(),
    node: z.string(),
  }),
});
export type AppInfo = z.infer<typeof AppInfoSchema>;

export const PING_MESSAGE_MAX_LENGTH = 1_000;

export const PingRequestSchema = z.strictObject({
  message: z.string().min(1).max(PING_MESSAGE_MAX_LENGTH),
});
export type PingRequest = z.infer<typeof PingRequestSchema>;

export const PingResponseSchema = z.object({
  message: z.string(),
  receivedAt: z.string().datetime(),
});
export type PingResponse = z.infer<typeof PingResponseSchema>;

export const ListConnectionsResponseSchema = z.object({
  connections: z.array(StoredConnectionSchema),
  secretStorage: z.enum(secretStorageStatuses),
});
export type ListConnectionsResponse = z.infer<typeof ListConnectionsResponseSchema>;

export const SaveConnectionRequestSchema = z.strictObject({
  profile: ConnectionDraftSchema,
  secrets: SecretUpdatesSchema,
});
/** As the renderer sends it: fields with defaults may be left out. */
export type SaveConnectionRequest = z.input<typeof SaveConnectionRequestSchema>;

export const ConnectionIdRequestSchema = z.strictObject({ id: z.uuid() });
export type ConnectionIdRequest = z.infer<typeof ConnectionIdRequestSchema>;

export const ConnectRequestSchema = z.strictObject({
  id: z.uuid(),
  /** Used for this connection only and never saved, e.g. a password the user chose not to store. */
  secrets: SecretUpdatesSchema.optional(),
});
export type ConnectRequest = z.infer<typeof ConnectRequestSchema>;

export const DeleteConnectionRequestSchema = ConnectionIdRequestSchema;
export type DeleteConnectionRequest = ConnectionIdRequest;

/** What a file is for; main picks the dialog title, filters and starting folder from it. */
export const filePurposes = ['tlsCaFile', 'tlsCertificateKeyFile', 'sshPrivateKey'] as const;
export type FilePurpose = (typeof filePurposes)[number];

export const OpenFileRequestSchema = z.strictObject({ purpose: z.enum(filePurposes) });
export type OpenFileRequest = z.infer<typeof OpenFileRequestSchema>;

export const OpenFileResponseSchema = z.object({
  /** The chosen file, or null if the user cancelled. */
  path: z.string().max(4096).nullable(),
});
export type OpenFileResponse = z.infer<typeof OpenFileResponseSchema>;

export const ipcContract = {
  'app:get-info': {
    request: z.undefined(),
    response: AppInfoSchema,
  },
  'app:copy-text': {
    request: CopyTextRequestSchema,
    response: CopyTextResponseSchema,
  },
  'system:ping': {
    request: PingRequestSchema,
    response: PingResponseSchema,
  },
  'settings:get': {
    request: z.undefined(),
    response: SettingsSchema,
  },
  'settings:set': {
    request: SettingsPatchSchema,
    response: SettingsSchema,
  },
  'updates:check': {
    request: z.undefined(),
    response: UpdateStatusSchema,
  },
  'updates:download': {
    request: z.undefined(),
    response: UpdateStatusSchema,
  },
  'updates:install': {
    request: UpdateInstallRequestSchema,
    response: UpdateInstallResponseSchema,
  },
  'crashes:list': {
    request: z.undefined(),
    response: CrashListResponseSchema,
  },
  'crashes:delete': {
    request: CrashDeleteRequestSchema,
    response: z.object({ deleted: z.number().int().nonnegative() }),
  },
  'sessions:list': {
    request: z.undefined(),
    response: SessionListResponseSchema,
  },
  'sessions:create': {
    request: z.undefined(),
    response: SessionCreateResponseSchema,
  },
  'sessions:open': {
    request: SessionOpenRequestSchema,
    response: SessionOpenResponseSchema,
  },
  'sessions:save': {
    request: SessionSaveRequestSchema,
    response: SessionSaveResponseSchema,
  },
  'sessions:rename': {
    request: SessionRenameRequestSchema,
    response: SessionRenameResponseSchema,
  },
  'sessions:delete': {
    request: SessionDeleteRequestSchema,
    response: SessionDeleteResponseSchema,
  },
  'compare:start': {
    request: CompareStartRequestSchema,
    response: CompareStartResponseSchema,
  },
  'compare:result': {
    request: CompareResultRequestSchema,
    response: CompareResultResponseSchema,
  },
  'compare:documents': {
    request: CompareDocumentsRequestSchema,
    response: CompareDocumentsResponseSchema,
  },
  'compare:export': {
    request: CompareExportRequestSchema,
    response: CompareExportResponseSchema,
  },
  'connections:list': {
    request: z.undefined(),
    response: ListConnectionsResponseSchema,
  },
  'connections:save': {
    request: SaveConnectionRequestSchema,
    response: StoredConnectionSchema,
  },
  'connections:export': {
    request: ConnectionExportRequestSchema,
    response: ConnectionExportResponseSchema,
  },
  'connections:import': {
    request: ConnectionImportRequestSchema,
    response: ConnectionImportResponseSchema,
  },
  'connections:delete': {
    request: DeleteConnectionRequestSchema,
    response: z.object({ deleted: z.boolean() }),
  },
  'connections:test': {
    request: TestConnectionRequestSchema,
    response: TestConnectionResultSchema,
  },
  'connections:cancel-test': {
    request: z.strictObject({ testId: z.uuid() }),
    response: z.object({ cancelled: z.boolean() }),
  },
  'connections:connect': {
    request: ConnectRequestSchema,
    response: ConnectionStateSchema,
  },
  'connections:disconnect': {
    request: ConnectionIdRequestSchema,
    response: ConnectionStateSchema,
  },
  'connections:states': {
    request: z.undefined(),
    response: z.array(ConnectionStateSchema),
  },
  'connections:auth-support': {
    request: z.undefined(),
    response: AuthSupportSchema,
  },
  'dialog:open-file': {
    request: OpenFileRequestSchema,
    response: OpenFileResponseSchema,
  },
  'browse:list-databases': {
    request: ListDatabasesRequestSchema,
    response: ListDatabasesResponseSchema,
  },
  'browse:list-collections': {
    request: ListCollectionsRequestSchema,
    response: ListCollectionsResponseSchema,
  },
  'browse:find': {
    request: FindDocumentsRequestSchema,
    response: FindDocumentsResponseSchema,
  },
  'browse:count': {
    request: CountDocumentsRequestSchema,
    response: CountDocumentsResponseSchema,
  },
  'browse:cancel': {
    request: CancelRequestSchema,
    response: CancelResponseSchema,
  },
  'browse:collection-stats': {
    request: CollectionStatsRequestSchema,
    response: CollectionStatsResponseSchema,
  },
  'browse:list-indexes': {
    request: ListIndexesRequestSchema,
    response: ListIndexesResponseSchema,
  },
  'browse:collection-options': {
    request: CollectionOptionsRequestSchema,
    response: CollectionOptionsResponseSchema,
  },
  'query:sample-schema': {
    request: SampleSchemaRequestSchema,
    response: SampleSchemaResponseSchema,
  },
  'schema:analyze': {
    request: SchemaAnalysisRequestSchema,
    response: SchemaAnalysisResponseSchema,
  },
  'query:history-list': {
    request: CollectionRefSchema,
    response: HistoryListResponseSchema,
  },
  'query:history-delete': {
    request: HistoryDeleteRequestSchema,
    response: DeletedCountSchema,
  },
  'query:saved-list': {
    request: CollectionRefSchema,
    response: SavedListResponseSchema,
  },
  'query:saved-save': {
    request: SaveQueryRequestSchema,
    response: SavedQuerySchema,
  },
  'query:saved-delete': {
    request: SavedDeleteRequestSchema,
    response: z.object({ deleted: z.boolean() }),
  },
  'script:run': {
    request: ScriptRunRequestSchema,
    response: ScriptRunResponseSchema,
  },
  'script:watch-start': {
    request: WatchStartRequestSchema,
    response: WatchStartResponseSchema,
  },
  'script:watch-stop': {
    request: WatchStopRequestSchema,
    response: WatchStopResponseSchema,
  },
  'export:start': {
    request: ExportRequestSchema,
    response: ExportResponseSchema,
  },
  'export:cancel': {
    request: ExportCancelRequestSchema,
    response: CancelResponseSchema,
  },
  'import:choose-file': {
    request: ImportChooseFileRequestSchema,
    response: ImportChooseFileResponseSchema,
  },
  'import:inspect': {
    request: ImportInspectRequestSchema,
    response: ImportInspectResponseSchema,
  },
  'import:preview': {
    request: ImportPreviewRequestSchema,
    response: ImportPreviewResponseSchema,
  },
  'import:run': {
    request: ImportRunRequestSchema,
    response: ImportRunResponseSchema,
  },
  'dump:start': {
    request: DumpRequestSchema,
    response: DumpResponseSchema,
  },
  'restore:choose': {
    request: RestoreChooseRequestSchema,
    response: RestoreChooseResponseSchema,
  },
  'restore:preview': {
    request: RestorePreviewRequestSchema,
    response: RestorePreviewResponseSchema,
  },
  'restore:run': {
    request: RestoreRunRequestSchema,
    response: RestoreRunResponseSchema,
  },
  'gridfs:choose-file': {
    request: GridfsChooseFileRequestSchema,
    response: GridfsChooseFileResponseSchema,
  },
  'gridfs:upload': {
    request: GridfsUploadRequestSchema,
    response: GridfsJobResponseSchema,
  },
  'gridfs:download': {
    request: GridfsDownloadRequestSchema,
    response: GridfsJobResponseSchema,
  },
  'gridfs:preview': {
    request: GridfsPreviewRequestSchema,
    response: GridfsPreviewResponseSchema,
  },
  'jobs:list': {
    request: JobListRequestSchema,
    response: JobListResponseSchema,
  },
  'jobs:cancel': {
    request: JobCancelRequestSchema,
    response: CancelResponseSchema,
  },
  'jobs:result': {
    request: JobResultRequestSchema,
    response: JobResultResponseSchema,
  },
  'edit:target-info': {
    request: EditTargetRequestSchema,
    response: EditTargetResponseSchema,
  },
  'edit:update-document': {
    request: UpdateDocumentRequestSchema,
    response: UpdateDocumentResponseSchema,
  },
  'edit:insert-document': {
    request: InsertDocumentRequestSchema,
    response: InsertDocumentResponseSchema,
  },
  'edit:delete-document': {
    request: DeleteDocumentRequestSchema,
    response: DeleteDocumentResponseSchema,
  },
  'edit:bulk-preview': {
    request: BulkPreviewRequestSchema,
    response: BulkPreviewResponseSchema,
  },
  'edit:bulk-run': {
    request: BulkRunRequestSchema,
    response: BulkRunResponseSchema,
  },
  'edit:pipeline-preview': {
    request: PipelineWritePreviewRequestSchema,
    response: PipelineWritePreviewResponseSchema,
  },
  'edit:pipeline-run': {
    request: PipelineWriteRunRequestSchema,
    response: PipelineWriteRunResponseSchema,
  },
  'edit:script-preview': {
    request: ScriptWritePreviewRequestSchema,
    response: ScriptWritePreviewResponseSchema,
  },
  'edit:script-run': {
    request: ScriptWriteRunRequestSchema,
    response: ScriptWriteRunResponseSchema,
  },
  'edit:index-preview': {
    request: IndexPreviewRequestSchema,
    response: IndexPreviewResponseSchema,
  },
  'edit:index-run': {
    request: IndexRunRequestSchema,
    response: IndexRunResponseSchema,
  },
  'edit:gridfs-delete': {
    request: GridfsDeleteRequestSchema,
    response: GridfsDeleteResponseSchema,
  },
  'edit:kill-op': {
    request: KillOpRequestSchema,
    response: KillOpResponseSchema,
  },
  'edit:cancel': {
    request: EditCancelRequestSchema,
    response: CancelResponseSchema,
  },
  'edit:undo-list': {
    request: UndoListRequestSchema,
    response: UndoListResponseSchema,
  },
  'edit:undo': {
    request: UndoRequestSchema,
    response: UndoResponseSchema,
  },
  'access:users': {
    request: UsersRequestSchema,
    response: UsersResponseSchema,
  },
  'access:roles': {
    request: RolesRequestSchema,
    response: RolesResponseSchema,
  },
  'ops:server-status': {
    request: ServerStatusRequestSchema,
    response: ServerStatusResponseSchema,
  },
  'ops:current': {
    request: CurrentOpsRequestSchema,
    response: CurrentOpsResponseSchema,
  },
  'aggregate:preview': {
    request: PipelinePreviewRequestSchema,
    response: PipelinePreviewResponseSchema,
  },
  'aggregate:run': {
    request: PipelineRunRequestSchema,
    response: PipelineRunResponseSchema,
  },
  'aggregate:count': {
    request: PipelineCountRequestSchema,
    response: PipelineCountResponseSchema,
  },
  'aggregate:export-code': {
    request: PipelineExportCodeRequestSchema,
    response: PipelineExportCodeResponseSchema,
  },
  'aggregate:history-list': {
    request: CollectionRefSchema,
    response: PipelineHistoryListResponseSchema,
  },
  'aggregate:history-delete': {
    request: HistoryDeleteRequestSchema,
    response: DeletedCountSchema,
  },
  'aggregate:saved-list': {
    request: CollectionRefSchema,
    response: SavedPipelineListResponseSchema,
  },
  'aggregate:saved-save': {
    request: SavePipelineRequestSchema,
    response: SavedPipelineSchema,
  },
  'aggregate:saved-delete': {
    request: SavedDeleteRequestSchema,
    response: z.object({ deleted: z.boolean() }),
  },
  'shell:open': {
    request: ShellOpenRequestSchema,
    response: ShellOpenResponseSchema,
  },
  'shell:evaluate': {
    request: ShellEvaluateRequestSchema,
    response: ShellEvaluateResponseSchema,
  },
  'shell:stop': {
    request: ShellIdRequestSchema,
    response: ShellStopResponseSchema,
  },
  'shell:restart': {
    request: ShellIdRequestSchema,
    response: ShellOpenResponseSchema,
  },
  'shell:close': {
    request: ShellIdRequestSchema,
    response: ShellCloseResponseSchema,
  },
  'shell:history-list': {
    request: ShellRefSchema,
    response: ShellHistoryListResponseSchema,
  },
  'shell:history-delete': {
    request: ShellHistoryDeleteRequestSchema,
    response: DeletedCountSchema,
  },
  'shell:confirm': {
    request: ShellConfirmAnswerSchema,
    response: ShellConfirmResponseSchema,
  },
  'shell:complete': {
    request: ShellCompleteRequestSchema,
    response: ShellCompleteResponseSchema,
  },
  'shell:globals': {
    request: ShellGlobalsRequestSchema,
    response: ShellGlobalsResponseSchema,
  },
  /** Only from the password prompt's window: see `createIpcSenderCheck`. */
  'shell-password:answer': {
    request: ShellPasswordAnswerSchema,
    response: ShellPasswordResponseSchema,
  },
} as const satisfies Record<string, { request: z.ZodType; response: z.ZodType }>;

export type IpcContract = typeof ipcContract;
export type IpcChannel = keyof IpcContract;
export type IpcRequest<C extends IpcChannel> = z.input<IpcContract[C]['request']>;
/** A request once main has validated it, with defaults filled in. */
export type IpcParsedRequest<C extends IpcChannel> = z.output<IpcContract[C]['request']>;
export type IpcResponse<C extends IpcChannel> = z.output<IpcContract[C]['response']>;

export const ipcChannels = Object.keys(ipcContract) as IpcChannel[];

export function isIpcChannel(value: unknown): value is IpcChannel {
  return typeof value === 'string' && Object.hasOwn(ipcContract, value);
}

/**
 * Events the main process pushes to the renderer. Main validates each payload
 * before sending; the renderer subscribes through named preload functions.
 */
export const ipcEvents = {
  /** A command chosen in the application menu, for the renderer to run. */
  'app:menu-command': z.strictObject({ command: CommandIdSchema }),
  /** Where updating stands: sent as it changes, and when the window loads. */
  'updates:status': UpdateStatusSchema,
  'connections:state-changed': ConnectionStateSchema,
  'export:progress': ExportProgressSchema,
  'jobs:progress': JobInfoSchema,
  /** A compare's counts as it runs, a few times a second at most, and when it ends. */
  'compare:progress': CompareProgressSchema,
  'script:watch-events': WatchEventsSchema,
  'shell:output': ShellOutputSchema,
  'shell:status': ShellStatusEventSchema,
  'shell:confirm-request': ShellConfirmRequestSchema,
} as const satisfies Record<string, z.ZodType>;

export type IpcEvents = typeof ipcEvents;
export type IpcEventChannel = keyof IpcEvents;
export type IpcEventPayload<C extends IpcEventChannel> = z.output<IpcEvents[C]>;
