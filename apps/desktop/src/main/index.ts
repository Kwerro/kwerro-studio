// SPDX-License-Identifier: GPL-3.0-or-later

import { release } from 'node:os';
import { join } from 'node:path';
import type { Settings } from '@burrowly/shared';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeTheme,
  net,
  safeStorage,
  session,
  shell,
} from 'electron';
import { AggregateService } from './aggregate/aggregate-service';
import { exportPipelineCode } from './aggregate/code-export';
import { PipelineStore } from './aggregate/pipeline-store';
import { BrowseService } from './browse/browse-service';
import { ReadOperations } from './browse/read-operations';
import { ScriptRunner } from './script/script-runner';
import { WatchService } from './script/watch-service';
import { WriteService } from './edit/write-service';
import { Exporter } from './query/exporter';
import { DumpService } from './transfer/dump-service';
import { forkDataHost } from './transfer/fork-data-host';
import { ImportService } from './transfer/import-service';
import { RestoreService } from './transfer/restore-service';
import { JobRunner } from './transfer/job-runner';
import { QueryStore } from './query/query-store';
import { AccessService } from './ops/access-service';
import { GridfsService } from './transfer/gridfs-service';
import { OpsService } from './ops/ops-service';
import { SchemaAnalysisService } from './query/schema-analysis';
import { SchemaSampler } from './query/schema-sampler';
import { ConnectionService } from './connections/connection-service';
import { ConnectionStore } from './connections/connection-store';
import {
  ConnectionFiles,
  connectionExportDialogOptions,
  connectionImportDialogOptions,
} from './connections/connection-files';
import { allowWeakLinuxEncryption, SecretStore } from './connections/secret-store';
import { createEventSender } from './ipc/events';
import { createHandlers } from './ipc/handlers';
import { registerIpcHandlers } from './ipc/register';
import {
  gridfsUploadDialogOptions,
  importDialogOptions,
  openFileDialogOptions,
  restoreDialogOptions,
} from './open-file';
import {
  codeDialogOptions,
  dumpDialogOptions,
  compareDialogOptions,
  exportDialogOptions,
  gridfsDialogOptions,
} from './save-file';
import { createLogger } from './logger';
import { buildMenuTemplate } from './menu/app-menu';
import { crashError, crashProcessOf, crashReason, isCrash } from './crashes/crash-record';
import { CrashStore } from './crashes/crash-store';
import { CompareService } from './compare/compare-service';
import { SessionStore } from './sessions/session-store';
import { SettingsStore } from './settings/settings-store';
import { UPDATE_PUBLIC_KEY } from './updates/update-key';
import { UpdateService, type UpdateSupport } from './updates/update-service';
import { windowBackground } from './settings/theme';
import { forkShellHost } from './shell/fork-shell-host';
import { PasswordPrompts } from './shell/password-prompts';
import { openPasswordWindow } from './shell/password-window';
import { ShellHistory } from './shell/shell-history';
import { ShellProcess } from './shell/shell-process';
import { ShellService } from './shell/shell-service';
import {
  createIpcSenderCheck,
  createPasswordPromptCheck,
  createTrustedOriginCheck,
  isAllowedExternalUrl,
} from './security/trusted-origin';

const logger = createLogger();

// E2E tests run against a throwaway data directory. Never honoured in packaged builds.
const userDataOverride = app.isPackaged ? undefined : process.env['BURROWLY_USER_DATA_DIR'];
if (userDataOverride) app.setPath('userData', userDataOverride);

const devServerUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
const rendererFile = join(__dirname, '../renderer/index.html');
const isTrustedUrl = createTrustedOriginCheck({
  devServerUrl,
  rendererFileUrl: pathToFileURL(rendererFile).href,
});

const promptFile = join(__dirname, '../renderer/password-prompt.html');
const isPasswordPromptUrl = createPasswordPromptCheck({
  devServerUrl,
  promptFileUrl: pathToFileURL(promptFile).href,
});

/** The main window, without the password prompt, which is its child. */
const mainWindows = (): BrowserWindow[] =>
  BrowserWindow.getAllWindows().filter((window) => !window.getParentWindow());

/** What ends with the page in the main window, when it reloads or closes. */
const mainWindowResets: Array<() => void> = [];
/** What the page in the main window is told once it has loaded. */
const mainWindowLoads: Array<() => void> = [];

/**
 * Whether this build updates itself: only packaged builds made by the release
 * workflow (which sets BURROWLY_RELEASE=1 at build time) with the update key.
 * deb and rpm installs are found but not replaced: their package manager owns them.
 */
function updateSupport(): UpdateSupport {
  if (!app.isPackaged) return { supported: false, reason: 'development' };
  if (!__BURROWLY_RELEASE__ || !UPDATE_PUBLIC_KEY) {
    return { supported: false, reason: 'not-a-release' };
  }
  return { supported: true, canInstall: process.platform !== 'linux' || !!process.env['APPIMAGE'] };
}

/** A small text asset of a release (an update's signature), never more than 1 KiB. */
async function fetchReleaseText(url: string): Promise<string> {
  const response = await net.fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > 1024) throw new Error('Too long');
  return text;
}

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 500,
    show: false,
    // The page's own background, so a dark theme never flashes white while it loads.
    backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
    title: 'Burrowly',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
    },
  });

  window.once('ready-to-show', () => window.show());
  const reset = () => mainWindowResets.forEach((run) => run());
  window.webContents.on('did-start-loading', reset);
  window.webContents.on('destroyed', reset);
  window.webContents.on('did-finish-load', () => mainWindowLoads.forEach((run) => run()));

  if (devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(rendererFile);
  }
  return window;
}

/** Locks down navigation, new windows, webviews and permissions for every web contents. */
function hardenWebContents(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedUrl(url)) {
        event.preventDefault();
        logger.warn('security.blocked_navigation');
      }
    });
    contents.on('will-redirect', (event, url) => {
      if (!isTrustedUrl(url)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      } else {
        logger.warn('security.blocked_window_open');
      }
      return { action: 'deny' };
    });
  });

  // Burrowly needs no browser permissions (camera, notifications, geolocation...).
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);
}

// Only one instance of the app; focus the existing window instead.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [existing] = mainWindows();
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
    }
  });

  void app.whenReady().then(async () => {
    hardenWebContents();
    const userData = app.getPath('userData');
    // Every window follows nativeTheme: its prefers-color-scheme is what the pages' styles read.
    const settings = new SettingsStore({
      file: join(userData, 'settings.json'),
      logger,
      onChanged: (changed) => {
        nativeTheme.themeSource = changed.theme;
        settingsListeners.forEach((listen) => listen(changed));
      },
    });
    nativeTheme.themeSource = (await settings.get()).theme;
    /** What follows settings besides the theme; services add themselves once made. */
    const settingsListeners: Array<(changed: Settings) => void> = [];
    // Crashes are kept on this machine only, without contents; crashReporter is never
    // started, so no minidump (which holds memory) is written or sent.
    const crashes = new CrashStore({
      file: join(userData, 'crashes.json'),
      logger,
      keeps: async () => (await settings.get()).crashes.keep,
      versions: {
        app: app.getVersion(),
        electron: process.versions.electron ?? 'unknown',
        os: `${process.platform} ${release()}`.slice(0, 80),
        arch: process.arch,
      },
    });
    app.on('render-process-gone', (_event, _contents, { reason, exitCode }) => {
      if (isCrash(reason)) {
        void crashes.record({ process: 'renderer', reason: crashReason(reason), exitCode });
      }
    });
    app.on('child-process-gone', (_event, details) => {
      if (isCrash(details.reason)) {
        void crashes.record({
          process: crashProcessOf(details),
          reason: crashReason(details.reason),
          exitCode: details.exitCode,
        });
      }
    });
    process.on('uncaughtExceptionMonitor', (error) => {
      void crashes.record({
        process: 'main',
        reason: 'uncaught',
        exitCode: null,
        error: crashError(error),
      });
    });
    nativeTheme.on('updated', () => {
      const background = windowBackground(nativeTheme.shouldUseDarkColors);
      for (const window of BrowserWindow.getAllWindows()) window.setBackgroundColor(background);
    });
    allowWeakLinuxEncryption(safeStorage, process.platform);
    const secrets = new SecretStore({
      file: join(userData, 'secrets.json'),
      safeStorage,
      platform: process.platform,
      logger,
    });
    // safeStorage reports its backend only once the app is ready.
    const storage = secrets.status();
    if (storage !== 'secure') logger.warn('secrets.storage_degraded', { status: storage });
    const connections = new ConnectionStore({
      file: join(userData, 'connections.json'),
      secrets,
      logger,
    });
    // Named query sessions, one file each; they hold query text as typed, so readable
    // by the user only, and nothing is written while the user keeps them off.
    const querySessions = new SessionStore({
      dir: join(userData, 'sessions'),
      logger,
      keeps: async () => (await settings.get()).sessions.keep,
      connectionIds: async () =>
        new Set((await connections.list()).connections.map((stored) => stored.profile.id)),
    });
    const sendEvent = createEventSender(() => mainWindows().map((window) => window.webContents), {
      logger,
    });
    const sessions = new ConnectionService({
      store: connections,
      logger,
      onStateChanged: (state) => {
        // Undo is for this session's connection: a closed connection forgets its changes.
        if (state.status === 'disconnected') {
          writes.forgetConnection(state.id);
          watches.forgetConnection(state.id);
          shells.connectionClosed(state.id);
        }
        sendEvent('connections:state-changed', state);
      },
    });
    app.once('before-quit', () => void sessions.closeAll());
    // One registry of running reads, so browse:cancel stops any of them.
    const operations = new ReadOperations({ sessions, logger });
    const browse = new BrowseService({ sessions, logger, operations });
    const schema = new SchemaSampler({ operations, logger });
    const schemaAnalysis = new SchemaAnalysisService({ operations, logger });
    const ops = new OpsService({ operations, logger });
    const access = new AccessService({ operations, logger });
    const queries = new QueryStore({
      file: join(userData, 'queries.json'),
      logger,
      remembersHistory: async (id) => (await connections.profile(id))?.rememberHistory ?? false,
    });
    const jobs = new JobRunner({
      logger,
      send: (job) => sendEvent('jobs:progress', job),
    });
    app.once('before-quit', () => jobs.cancelAll());
    // Compares only read, through the connections' live clients; each runs as a job.
    const compare = new CompareService({
      sessions,
      jobs,
      logger,
      send: (summary) => sendEvent('compare:progress', summary),
      fork: forkDataHost,
      saveFile: async (name) => {
        const options = compareDialogOptions(name, app.getPath('downloads'));
        const parent = BrowserWindow.getFocusedWindow();
        const result = parent
          ? await dialog.showSaveDialog(parent, options)
          : await dialog.showSaveDialog(options);
        return result.canceled ? null : (result.filePath ?? null);
      },
    });
    const exporter = new Exporter({
      fork: forkDataHost,
      jobs,
      operations,
      logger,
      onProgress: (progress) => sendEvent('export:progress', progress),
    });
    const writes = new WriteService({ profiles: connections, operations, logger });
    const dumps = new DumpService({
      operations,
      jobs,
      chooseTarget: async (request) => {
        const options = dumpDialogOptions(request, app.getPath('downloads'));
        const parent = BrowserWindow.getFocusedWindow();
        const result = parent
          ? await dialog.showSaveDialog(parent, options)
          : await dialog.showSaveDialog(options);
        return result.canceled ? null : (result.filePath ?? null);
      },
      fork: forkDataHost,
      toolVersion: `burrowly-${app.getVersion()}`,
      logger,
    });
    const gridfs = new GridfsService({
      operations,
      writes,
      jobs,
      fork: forkDataHost,
      logger,
      chooseFile: async () => {
        const options = gridfsUploadDialogOptions();
        const parent = BrowserWindow.getFocusedWindow();
        const result = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
      chooseTarget: async (filename) => {
        const options = gridfsDialogOptions(filename, app.getPath('downloads'));
        const parent = BrowserWindow.getFocusedWindow();
        const result = parent
          ? await dialog.showSaveDialog(parent, options)
          : await dialog.showSaveDialog(options);
        return result.canceled ? null : (result.filePath ?? null);
      },
    });
    const imports = new ImportService({
      writes,
      jobs,
      fork: forkDataHost,
      logger,
      chooseFile: async () => {
        const options = importDialogOptions();
        const parent = BrowserWindow.getFocusedWindow();
        const result = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
    });
    const restores = new RestoreService({
      writes,
      jobs,
      fork: forkDataHost,
      logger,
      chooseSource: async (form) => {
        const options = restoreDialogOptions(form);
        const parent = BrowserWindow.getFocusedWindow();
        const result = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
    });
    const watches = new WatchService({
      sessions,
      logger,
      send: (events) => sendEvent('script:watch-events', events),
    });
    const aggregate = new AggregateService({ operations, logger });
    const scripts = new ScriptRunner({ operations, logger });
    // Change streams belong to the window that opened them: a reload or close stops them all.
    mainWindowResets.push(() => watches.stopAll());
    app.once('before-quit', () => watches.stopAll());
    const shellHistory = new ShellHistory({
      file: join(userData, 'shell-history.json'),
      logger,
      remembersHistory: async (id) => (await connections.profile(id))?.rememberHistory ?? false,
    });
    const passwordPrompts = new PasswordPrompts((title) =>
      openPasswordWindow({
        title,
        parent: mainWindows()[0],
        preload: join(__dirname, '../preload/password-prompt.js'),
        load: (window) =>
          void (devServerUrl
            ? window.loadURL(new URL('password-prompt.html', devServerUrl).href)
            : window.loadFile(promptFile)),
      }),
    );
    const shells = new ShellService({
      client: (id) => sessions.client(id),
      readOnly: async (id) => (await connections.profile(id))?.readOnly ?? true,
      startProcess: ({ onEnded }) =>
        ShellProcess.start({ fork: forkShellHost, logger, ...(onEnded && { onEnded }) }),
      history: shellHistory,
      writes,
      watches,
      sendOutput: (output) => sendEvent('shell:output', output),
      sendStatus: (status) => sendEvent('shell:status', status),
      sendConfirm: (request) => sendEvent('shell:confirm-request', request),
      askPassword: async (connectionId, signal) => {
        const name = (await connections.profile(connectionId))?.name ?? 'Burrowly';
        return passwordPrompts.ask(`Password: ${name}`, signal);
      },
      passwordGate: operations.passwordGate,
      logger,
    });
    // Shells belong to the window that opened them: a reload or close ends them all.
    mainWindowResets.push(() => shells.closeAll());
    app.once('before-quit', () => shells.closeAll());
    const support = updateSupport();
    const updates = new UpdateService({
      updater: support.supported ? (await import('electron-updater')).autoUpdater : null,
      support,
      publicKeyPem: UPDATE_PUBLIC_KEY,
      fetchText: fetchReleaseText,
      running: () => ({
        jobs: jobs.activeCount(),
        shells: shells.runningInputs(),
        streams: watches.openStreams(),
      }),
      stopRunning: () => {
        jobs.cancelAll();
        shells.closeAll();
        watches.stopAll();
      },
      send: (status) => sendEvent('updates:status', status),
      logger,
    });
    mainWindowLoads.push(() => sendEvent('updates:status', updates.current()));
    updates.setEnabled((await settings.get()).updates.enabled);
    settingsListeners.push((changed) => updates.setEnabled(changed.updates.enabled));
    const pipelines = new PipelineStore({
      file: join(userData, 'pipelines.json'),
      logger,
      remembersHistory: async (id) => (await connections.profile(id))?.rememberHistory ?? false,
    });
    registerIpcHandlers(
      createHandlers({
        writeClipboard: (text) => clipboard.writeText(text),
        appInfo: {
          name: app.getName(),
          version: app.getVersion(),
          platform: process.platform,
          arch: process.arch,
          versions: process.versions,
        },
        now: () => new Date(),
        settings,
        crashes,
        querySessions,
        compare,
        updates,
        connections,
        connectionFiles: new ConnectionFiles({
          store: connections,
          logger,
          chooseTarget: async (format) => {
            const options = connectionExportDialogOptions(format, app.getPath('documents'));
            const parent = BrowserWindow.getFocusedWindow();
            const result = parent
              ? await dialog.showSaveDialog(parent, options)
              : await dialog.showSaveDialog(options);
            return result.canceled ? null : (result.filePath ?? null);
          },
          chooseSource: async () => {
            const options = connectionImportDialogOptions();
            const parent = BrowserWindow.getFocusedWindow();
            const result = parent
              ? await dialog.showOpenDialog(parent, options)
              : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
          },
        }),
        sessions,
        openFile: async (purpose) => {
          const options = openFileDialogOptions(purpose);
          const parent = BrowserWindow.getFocusedWindow();
          const result = parent
            ? await dialog.showOpenDialog(parent, options)
            : await dialog.showOpenDialog(options);
          return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        browse,
        schema,
        schemaAnalysis,
        ops,
        access,
        gridfs,
        queries,
        saveExportFile: async (collection, format) => {
          const options = exportDialogOptions(collection, format, app.getPath('downloads'));
          const parent = BrowserWindow.getFocusedWindow();
          const result = parent
            ? await dialog.showSaveDialog(parent, options)
            : await dialog.showSaveDialog(options);
          return result.canceled ? null : (result.filePath ?? null);
        },
        exporter,
        imports,
        dumps,
        restores,
        jobs,
        scripts,
        watches,
        writes,
        aggregate,
        pipelines,
        exportCode: (request) =>
          exportPipelineCode(request, {
            writeClipboard: (text) => clipboard.writeText(text),
            chooseFile: async (language) => {
              const options = codeDialogOptions(language, app.getPath('downloads'));
              const parent = BrowserWindow.getFocusedWindow();
              const result = parent
                ? await dialog.showSaveDialog(parent, options)
                : await dialog.showSaveDialog(options);
              return result.canceled ? null : (result.filePath ?? null);
            },
            logger,
          }),
        shells,
        shellHistory,
        passwordPrompts,
        logger,
      }),
      {
        logger,
        isTrustedSender: createIpcSenderCheck({ isTrustedUrl, isPasswordPromptUrl }),
      },
    );
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        buildMenuTemplate({
          platform:
            process.platform === 'darwin'
              ? 'mac'
              : process.platform === 'win32'
                ? 'windows'
                : 'linux',
          appName: app.getName(),
          dev: !app.isPackaged,
          send: (command) => sendEvent('app:menu-command', { command }),
        }),
      ),
    );
    createMainWindow();
    logger.info('app.ready', { version: app.getVersion() });

    app.on('activate', () => {
      if (mainWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
