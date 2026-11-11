// SPDX-License-Identifier: GPL-3.0-or-later

import type { CommandId } from '../app/commands';
import type { CrashDeleteRequest, CrashListResponse } from '../app/crashes';
import type { Settings, SettingsPatch } from '../app/settings';
import type { UpdateInstallRequest, UpdateInstallResponse, UpdateStatus } from '../app/updates';
import type {
  CompareDocumentsRequest,
  CompareDocumentsResponse,
  CompareExportRequest,
  CompareExportResponse,
  CompareProgress,
  CompareResultRequest,
  CompareResultResponse,
  CompareStartRequest,
  CompareStartResponse,
} from '../compare/compare';
import type {
  SessionCreateResponse,
  SessionDeleteRequest,
  SessionDeleteResponse,
  SessionListResponse,
  SessionOpenRequest,
  SessionOpenResponse,
  SessionRenameRequest,
  SessionRenameResponse,
  SessionSaveRequest,
  SessionSaveResponse,
} from '../sessions/ipc';
import type {
  CollectionOptionsRequest,
  CollectionOptionsResponse,
  CollectionStatsRequest,
  CollectionStatsResponse,
  ListIndexesRequest,
  ListIndexesResponse,
} from '../browse/collection-info';
import type {
  CancelRequest,
  CancelResponse,
  CountDocumentsRequest,
  CountDocumentsResponse,
  FindDocumentsRequest,
  FindDocumentsResponse,
} from '../browse/documents';
import type {
  ListCollectionsRequest,
  ListCollectionsResponse,
  ListDatabasesRequest,
  ListDatabasesResponse,
} from '../browse/namespaces';
import type { StoredConnection } from '../connections/profile';
import type {
  ConnectionExportRequest,
  ConnectionExportResponse,
  ConnectionImportResponse,
} from '../connections/files';
import type {
  CurrentOpsRequest,
  CurrentOpsResponse,
  KillOpRequest,
  KillOpResponse,
} from '../ops/current-ops';
import type { ServerStatusRequest, ServerStatusResponse } from '../ops/server-status';
import type {
  GridfsChooseFileResponse,
  GridfsDeleteRequest,
  GridfsDeleteResponse,
  GridfsDownloadRequest,
  GridfsJobResponse,
  GridfsPreviewRequest,
  GridfsPreviewResponse,
  GridfsUploadRequest,
} from '../transfer/gridfs';
import type { RolesRequest, RolesResponse, UsersRequest, UsersResponse } from '../ops/access';
import type {
  IndexPreviewRequest,
  IndexPreviewResponse,
  IndexRunRequest,
  IndexRunResponse,
} from '../edit/indexes';
import type {
  ShellCloseResponse,
  ShellCompleteRequest,
  ShellCompleteResponse,
  ShellConfirmAnswer,
  ShellConfirmRequest,
  ShellConfirmResponse,
  ShellGlobalsRequest,
  ShellGlobalsResponse,
  ShellEvaluateRequest,
  ShellEvaluateResponse,
  ShellHistoryDeleteRequest,
  ShellHistoryListResponse,
  ShellIdRequest,
  ShellOpenRequest,
  ShellOpenResponse,
  ShellOutput,
  ShellRef,
  ShellStatusEvent,
  ShellStopResponse,
} from '../shell/ipc';
import type {
  ExportCancelRequest,
  ExportProgress,
  ExportRequest,
  ExportResponse,
} from '../query/export';
import type {
  JobCancelRequest,
  JobInfo,
  JobListResponse,
  JobResultRequest,
  JobResultResponse,
} from '../transfer/jobs';
import type {
  ImportChooseFileResponse,
  ImportInspectRequest,
  ImportInspectResponse,
  ImportPreviewRequest,
  ImportPreviewResponse,
  ImportRunRequest,
  ImportRunResponse,
} from '../transfer/imports';
import type { DumpRequest, DumpResponse } from '../transfer/dumps';
import type {
  RestoreChooseRequest,
  RestoreChooseResponse,
  RestorePreviewRequest,
  RestorePreviewResponse,
  RestoreRunRequest,
  RestoreRunResponse,
} from '../transfer/restores';
import type {
  CollectionRef,
  HistoryDeleteRequest,
  HistoryListResponse,
  SavedDeleteRequest,
  SavedListResponse,
  SavedQuery,
  SaveQueryRequest,
} from '../query/history';
import type {
  DeleteDocumentRequest,
  DeleteDocumentResponse,
  InsertDocumentRequest,
  InsertDocumentResponse,
  UpdateDocumentRequest,
  UpdateDocumentResponse,
} from '../edit/documents';
import type {
  BulkPreviewRequest,
  BulkPreviewResponse,
  BulkRunRequest,
  BulkRunResponse,
  EditCancelRequest,
} from '../edit/bulk';
import type { EditTargetRequest, EditTargetResponse } from '../edit/target';
import type { UndoListRequest, UndoListResponse, UndoRequest, UndoResponse } from '../edit/undo';
import type { PipelinePreviewRequest, PipelinePreviewResponse } from '../aggregate/preview';
import type {
  PipelineWritePreviewRequest,
  PipelineWritePreviewResponse,
  PipelineWriteRunRequest,
  PipelineWriteRunResponse,
} from '../edit/pipeline';
import type {
  ScriptWritePreviewRequest,
  ScriptWritePreviewResponse,
  ScriptWriteRunRequest,
  ScriptWriteRunResponse,
} from '../edit/script';
import type {
  PipelineCountRequest,
  PipelineCountResponse,
  PipelineRunRequest,
  PipelineRunResponse,
} from '../aggregate/run';
import type {
  PipelineHistoryListResponse,
  SavedPipeline,
  SavedPipelineListResponse,
  SavePipelineRequest,
} from '../aggregate/library';
import type {
  PipelineExportCodeRequest,
  PipelineExportCodeResponse,
} from '../aggregate/export-code';
import type {
  SampleSchemaRequest,
  SampleSchemaResponse,
  SchemaAnalysisRequest,
  SchemaAnalysisResponse,
} from '../query/schema';
import type { ScriptRunRequest, ScriptRunResponse } from '../query/script';
import type {
  WatchEvents,
  WatchStartRequest,
  WatchStartResponse,
  WatchStopRequest,
  WatchStopResponse,
} from '../query/watch';
import type {
  AuthSupport,
  ConnectionState,
  TestConnectionRequest,
  TestConnectionResult,
} from '../connections/status';
import type {
  AppInfo,
  CopyTextRequest,
  CopyTextResponse,
  ConnectionIdRequest,
  ConnectRequest,
  DeleteConnectionRequest,
  ListConnectionsResponse,
  OpenFileRequest,
  OpenFileResponse,
  PingRequest,
  PingResponse,
  SaveConnectionRequest,
} from './contract';

/**
 * The narrow API the preload script exposes to the renderer as
 * `window.burrowly`. It deliberately offers named, typed functions rather
 * than a generic `invoke`, so the renderer can only reach channels we chose
 * to expose. Rejects with an `Error` carrying a user-safe message when the main
 * process refuses a call (`contextBridge` keeps only the message, not the class).
 */
export interface BurrowlyApi {
  app: {
    getInfo(): Promise<AppInfo>;
    /** Puts text on the clipboard (main writes it). */
    copyText(request: CopyTextRequest): Promise<CopyTextResponse>;
    /** A command chosen in the application menu. */
    onMenuCommand(listener: (event: { command: CommandId }) => void): () => void;
  };
  system: {
    ping(request: PingRequest): Promise<PingResponse>;
  };
  settings: {
    get(): Promise<Settings>;
    /** Changes some settings and returns them all. */
    set(patch: SettingsPatch): Promise<Settings>;
  };
  updates: {
    /** Asks GitHub for a newer version, now. */
    check(): Promise<UpdateStatus>;
    /** Downloads the version found, and checks its signature. */
    download(): Promise<UpdateStatus>;
    /** Restarts into the downloaded version, unless work is running and may not be stopped. */
    install(request: UpdateInstallRequest): Promise<UpdateInstallResponse>;
    onStatus(listener: (status: UpdateStatus) => void): () => void;
  };
  crashes: {
    /** The crashes kept on this machine, newest first. */
    list(): Promise<CrashListResponse>;
    delete(request: CrashDeleteRequest): Promise<{ deleted: number }>;
  };
  /** Named query sessions: the open tabs and what is typed in them, kept as the user works. */
  sessions: {
    /** Every session that could be read, the last one used first. */
    list(): Promise<SessionListResponse>;
    /** A new session called `Unnamed-N`; written once it has a tab or a chosen name. */
    create(): Promise<SessionCreateResponse>;
    /** A session's tabs; it becomes the last one used. */
    open(request: SessionOpenRequest): Promise<SessionOpenResponse>;
    save(request: SessionSaveRequest): Promise<SessionSaveResponse>;
    rename(request: SessionRenameRequest): Promise<SessionRenameResponse>;
    delete(request: SessionDeleteRequest): Promise<SessionDeleteResponse>;
  };
  /** Basic data compare: two collections or query results, matched by `_id`; it only reads. */
  compare: {
    /** Starts a compare as a job; stop it with `jobs.cancel`. */
    start(request: CompareStartRequest): Promise<CompareStartResponse>;
    /** A page of the differences kept, with the counts so far. */
    result(request: CompareResultRequest): Promise<CompareResultResponse>;
    /** Both sides' document of one `_id`, read again now. */
    documents(request: CompareDocumentsRequest): Promise<CompareDocumentsResponse>;
    /** Runs the compare again, writing every difference to a file main asks for; a job. */
    export(request: CompareExportRequest): Promise<CompareExportResponse>;
    onProgress(listener: (progress: CompareProgress) => void): () => void;
  };
  connections: {
    list(): Promise<ListConnectionsResponse>;
    save(request: SaveConnectionRequest): Promise<StoredConnection>;
    delete(request: DeleteConnectionRequest): Promise<{ deleted: boolean }>;
    /** Writes connections to a file main asks for (its Save dialog). */
    exportFile(request: ConnectionExportRequest): Promise<ConnectionExportResponse>;
    /** Reads connections from a file main asks for (its Open dialog), and saves them. */
    importFile(): Promise<ConnectionImportResponse>;
    test(request: TestConnectionRequest): Promise<TestConnectionResult>;
    cancelTest(request: { testId: string }): Promise<{ cancelled: boolean }>;
    connect(request: ConnectRequest): Promise<ConnectionState>;
    disconnect(request: ConnectionIdRequest): Promise<ConnectionState>;
    states(): Promise<ConnectionState[]>;
    /** Which optional sign-in methods (Kerberos) work on this computer. */
    authSupport(): Promise<AuthSupport>;
    /** Subscribes to live state changes. Returns a function that unsubscribes. */
    onStateChanged(listener: (state: ConnectionState) => void): () => void;
  };
  dialog: {
    /** Shows the native Open dialog; resolves with the chosen path only. */
    openFile(request: OpenFileRequest): Promise<OpenFileResponse>;
  };
  browse: {
    listDatabases(request: ListDatabasesRequest): Promise<ListDatabasesResponse>;
    listCollections(request: ListCollectionsRequest): Promise<ListCollectionsResponse>;
    /** One page of documents, each as canonical Extended JSON. */
    find(request: FindDocumentsRequest): Promise<FindDocumentsResponse>;
    count(request: CountDocumentsRequest): Promise<CountDocumentsResponse>;
    /** Stops a find or count started with this request id; it then rejects as cancelled. */
    cancel(request: CancelRequest): Promise<CancelResponse>;
    /** Storage statistics; cancellable like find. Not available for views. */
    collectionStats(request: CollectionStatsRequest): Promise<CollectionStatsResponse>;
    listIndexes(request: ListIndexesRequest): Promise<ListIndexesResponse>;
    /** Creation options, validation rules and, for views, their definition. */
    collectionOptions(request: CollectionOptionsRequest): Promise<CollectionOptionsResponse>;
  };
  query: {
    /**
     * Field paths and their types from a sample of the collection, for
     * autocomplete. Never returns values. Cancel it with `browse.cancel`.
     */
    sampleSchema(request: SampleSchemaRequest): Promise<SampleSchemaResponse>;
    /**
     * Schema analysis of a sample: types, how often each path appears, and its
     * values (most common, distinct, ranges, lengths). Values are never logged.
     * Cancel it with `browse.cancel`.
     */
    analyzeSchema(request: SchemaAnalysisRequest): Promise<SchemaAnalysisResponse>;
    /** The queries run on a collection, newest first. */
    historyList(request: CollectionRef): Promise<HistoryListResponse>;
    /** Deletes one history entry, or the collection's whole history. */
    historyDelete(request: HistoryDeleteRequest): Promise<{ deleted: number }>;
    /** The queries saved for a collection, by name. */
    savedList(request: CollectionRef): Promise<SavedListResponse>;
    savedSave(request: SaveQueryRequest): Promise<SavedQuery>;
    savedDelete(request: SavedDeleteRequest): Promise<{ deleted: boolean }>;
  };
  script: {
    /**
     * Runs one Script-mode statement other than a plain find, such as a
     * count or `distinct`. Main parses the text again and only reads.
     * Cancel it with `browse.cancel`.
     */
    run(request: ScriptRunRequest): Promise<ScriptRunResponse>;
    /** Opens a change stream (`watch(…)`); its events arrive through `onWatchEvents`. */
    watchStart(request: WatchStartRequest): Promise<WatchStartResponse>;
    /** Closes a change stream; its last batch says it ended. */
    watchStop(request: WatchStopRequest): Promise<WatchStopResponse>;
    /** Subscribes to the events of open change streams. Returns a function that unsubscribes. */
    onWatchEvents(listener: (events: WatchEvents) => void): () => void;
  };
  export: {
    /**
     * Shows the Save dialog, then writes what the query selects to the file
     * chosen. Resolves when the file is complete; rejects as cancelled after
     * `cancel`, leaving no file behind.
     */
    start(request: ExportRequest): Promise<ExportResponse>;
    cancel(request: ExportCancelRequest): Promise<CancelResponse>;
    /** Subscribes to progress of running exports. Returns a function that unsubscribes. */
    onProgress(listener: (progress: ExportProgress) => void): () => void;
  };
  import: {
    /** Shows the Open dialog in main. The renderer gets a source id, never the path. */
    chooseFile(request: Record<string, never>): Promise<ImportChooseFileResponse>;
    /** The chosen file's format, columns or fields, from its first documents. */
    inspect(request: ImportInspectRequest): Promise<ImportInspectResponse>;
    /** The first documents as they would be written. Refused on read-only connections. */
    preview(request: ImportPreviewRequest): Promise<ImportPreviewResponse>;
    /** Starts a previewed import, or a check of the whole file, as a job. */
    run(request: ImportRunRequest): Promise<ImportRunResponse>;
  };
  dump: {
    /** Asks where to write, and starts the dump as a job. Reads only. */
    start(request: DumpRequest): Promise<DumpResponse>;
  };
  restore: {
    /** Shows the Open dialog for an archive or a dump folder; main keeps the path. */
    choose(request: RestoreChooseRequest): Promise<RestoreChooseResponse>;
    /** What a restore would do to each collection. Writes nothing. */
    preview(request: RestorePreviewRequest): Promise<RestorePreviewResponse>;
    /** Starts a previewed restore as a job. */
    run(request: RestoreRunRequest): Promise<RestoreRunResponse>;
  };
  jobs: {
    /** Jobs running and recently finished, so a reloaded window can find them again. */
    list(request: Record<string, never>): Promise<JobListResponse>;
    cancel(request: JobCancelRequest): Promise<CancelResponse>;
    /** What a job did, once it has ended. */
    result(request: JobResultRequest): Promise<JobResultResponse>;
    /** Subscribes to changes in jobs. Returns a function that unsubscribes. */
    onProgress(listener: (job: JobInfo) => void): () => void;
  };
  edit: {
    /** What the server allows on a collection: its kind, capped, shard key, in-place edits. */
    targetInfo(request: EditTargetRequest): Promise<EditTargetResponse>;
    /**
     * Saves an edited document: only what changed, and only if nobody changed
     * those fields since it was read (else the outcome is `conflict`).
     */
    updateDocument(request: UpdateDocumentRequest): Promise<UpdateDocumentResponse>;
    /** Inserts one document; one without an `_id` gets an ObjectId. */
    insertDocument(request: InsertDocumentRequest): Promise<InsertDocumentResponse>;
    /** Deletes one document by `_id`. */
    deleteDocument(request: DeleteDocumentRequest): Promise<DeleteDocumentResponse>;
    /** How many documents a bulk update or delete would touch, with a few of them. Changes nothing. */
    bulkPreview(request: BulkPreviewRequest): Promise<BulkPreviewResponse>;
    /** Runs a previewed bulk change; rejects as cancelled after `cancel`. */
    bulkRun(request: BulkRunRequest): Promise<BulkRunResponse>;
    /**
     * What a pipeline ending in `$out` or `$merge` would write, and where.
     * Changes nothing; refused on read-only connections.
     */
    pipelinePreview(request: PipelineWritePreviewRequest): Promise<PipelineWritePreviewResponse>;
    /**
     * Runs a previewed pipeline that writes, once. Stop it with `cancel`.
     */
    pipelineRun(request: PipelineWriteRunRequest): Promise<PipelineWriteRunResponse>;
    /**
     * What a Script-mode write (`insertOne(…)`, `drop()`, …) would do, and
     * how it must be confirmed. Changes nothing; refused on read-only connections.
     */
    scriptPreview(request: ScriptWritePreviewRequest): Promise<ScriptWritePreviewResponse>;
    /** Runs a previewed Script-mode write, once. Stop it with `cancel`. */
    scriptRun(request: ScriptWriteRunRequest): Promise<ScriptWriteRunResponse>;
    /**
     * What an index change (create, drop, hide, unhide, TTL) would do, and how
     * it must be confirmed. Changes nothing; refused on read-only connections.
     */
    indexPreview(request: IndexPreviewRequest): Promise<IndexPreviewResponse>;
    /** Runs a previewed index change, once. Stop a build with `cancel`. */
    indexRun(request: IndexRunRequest): Promise<IndexRunResponse>;
    /**
     * Ends one running operation with killOp, after reading it again: refused
     * when it ended or changed, and on read-only connections.
     */
    killOp(request: KillOpRequest): Promise<KillOpResponse>;
    /** Deletes GridFS files: documents, then chunks. Several need the bucket's name typed. */
    gridfsDelete(request: GridfsDeleteRequest): Promise<GridfsDeleteResponse>;
    /** Stops a running bulk change on the server. Changes made before the stop remain. */
    cancel(request: EditCancelRequest): Promise<CancelResponse>;
    /** The connection's single-document changes this session that can still be undone. */
    undoList(request: UndoListRequest): Promise<UndoListResponse>;
    /** Takes back one change, unless the document changed since. */
    undo(request: UndoRequest): Promise<UndoResponse>;
  };
  gridfs: {
    /** Asks for a file to upload in main's Open dialog; the renderer gets its name and size. */
    chooseFile(request: Record<string, never>): Promise<GridfsChooseFileResponse>;
    /** Uploads a chosen file into a bucket, as a job. Refused on read-only connections. */
    upload(request: GridfsUploadRequest): Promise<GridfsJobResponse>;
    /** Saves a file through main's Save dialog, as a job. */
    download(request: GridfsDownloadRequest): Promise<GridfsJobResponse>;
    /** The start of a file as text, or a small image, to show without saving it. */
    preview(request: GridfsPreviewRequest): Promise<GridfsPreviewResponse>;
  };
  access: {
    /**
     * Users of one database or the whole deployment, or one user with
     * inherited roles and privileges. Never credentials or custom data.
     */
    users(request: UsersRequest): Promise<UsersResponse>;
    /** Roles of a database, built-in ones if asked, with privileges and what they inherit. */
    roles(request: RolesRequest): Promise<RolesResponse>;
  };
  ops: {
    /**
     * Operations running on the server ($currentOp), filtered; never at the
     * same time as a command holding a password. Commands of user commands
     * are left out. Cancel with `browse.cancel`.
     */
    current(request: CurrentOpsRequest): Promise<CurrentOpsResponse>;
    /** serverStatus of the server the connection reaches; cancel with `browse.cancel`. */
    serverStatus(request: ServerStatusRequest): Promise<ServerStatusResponse>;
  };
  aggregate: {
    /**
     * The first documents a pipeline outputs, for a stage's preview. Never
     * writes: pipelines with `$out` or `$merge` are refused. Cancel it with
     * `browse.cancel`.
     */
    preview(request: PipelinePreviewRequest): Promise<PipelinePreviewResponse>;
    /**
     * One page of what the whole pipeline outputs. Never writes. Cancel it
     * with `browse.cancel`.
     */
    run(request: PipelineRunRequest): Promise<PipelineRunResponse>;
    /** How many documents the pipeline outputs; null when that took too long. */
    count(request: PipelineCountRequest): Promise<PipelineCountResponse>;
    /**
     * The pipeline as code, copied to the clipboard or saved to a file the
     * user picks. Main reads the pipeline again and writes the code itself.
     */
    exportCode(request: PipelineExportCodeRequest): Promise<PipelineExportCodeResponse>;
    /** The pipelines run on a collection, newest first. */
    historyList(request: CollectionRef): Promise<PipelineHistoryListResponse>;
    /** Deletes one history entry, or the collection's whole pipeline history. */
    historyDelete(request: HistoryDeleteRequest): Promise<{ deleted: number }>;
    /** The pipelines saved for a collection, by name. */
    savedList(request: CollectionRef): Promise<SavedPipelineListResponse>;
    savedSave(request: SavePipelineRequest): Promise<SavedPipeline>;
    savedDelete(request: SavedDeleteRequest): Promise<{ deleted: boolean }>;
  };
  shell: {
    /** Starts a shell on a connected connection and database; one process per shell. */
    open(request: ShellOpenRequest): Promise<ShellOpenResponse>;
    /**
     * Runs one input and resolves with how it ended. Printed lines arrive
     * through `onOutput`, tagged with the request's `evaluationId`.
     */
    evaluate(request: ShellEvaluateRequest): Promise<ShellEvaluateResponse>;
    /** Stops the running input; the shell's variables are kept. */
    stop(request: ShellIdRequest): Promise<ShellStopResponse>;
    /** Ends the shell's process and starts a new one: its variables are lost. */
    restart(request: ShellIdRequest): Promise<ShellOpenResponse>;
    /** Ends the shell's process for good. */
    close(request: ShellIdRequest): Promise<ShellCloseResponse>;
    /** The inputs run on a connection and database, newest first. */
    historyList(request: ShellRef): Promise<ShellHistoryListResponse>;
    /** Deletes one history entry, or the database's whole shell history. */
    historyDelete(request: ShellHistoryDeleteRequest): Promise<{ deleted: number }>;
    /** Answers a destructive write waiting for the user: run it, or cancel it (the input stops). */
    confirm(request: ShellConfirmAnswer): Promise<ShellConfirmResponse>;
    /** For completion: the collection names of a database on the shell's connection. */
    complete(request: ShellCompleteRequest): Promise<ShellCompleteResponse>;
    /** For the editor: the shell's global names, and whether `code` compiles. Runs nothing. */
    globals(request: ShellGlobalsRequest): Promise<ShellGlobalsResponse>;
    onOutput(listener: (output: ShellOutput) => void): () => void;
    onStatus(listener: (status: ShellStatusEvent) => void): () => void;
    onConfirmRequest(listener: (request: ShellConfirmRequest) => void): () => void;
  };
}

/** The key under which the preload script exposes `BurrowlyApi`. */
export const BURROWLY_API_KEY = 'burrowly';
