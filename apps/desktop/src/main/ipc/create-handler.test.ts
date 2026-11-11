// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest';
import type { ExportRequest } from '@burrowly/shared';
import type { Logger } from '../logger';
import { createIpcHandler, type IpcHandler } from './create-handler';
import { createHandlers } from './handlers';
import { UserFacingError } from './user-facing-error';

const trusted = { senderUrl: 'file:///app/out/renderer/index.html' };

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

type HandlerDeps = Parameters<typeof createHandlers>[0];

function makeDeps(overrides: Partial<HandlerDeps> = {}): HandlerDeps {
  return {
    appInfo: {
      name: 'Burrowly',
      version: '0.0.0',
      platform: 'linux',
      arch: 'x64',
      versions: { node: '24.0.0' },
    },
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    writeClipboard: vi.fn(),
    settings: { get: vi.fn(), set: vi.fn() },
    crashes: { list: vi.fn(), delete: vi.fn() },
    querySessions: {
      list: vi.fn(),
      create: vi.fn(),
      open: vi.fn(),
      save: vi.fn(),
      setName: vi.fn(),
      delete: vi.fn(),
      deleteConnection: vi.fn(() => Promise.resolve({ tabs: 0, sessions: 0 })),
    },
    compare: { start: vi.fn(), result: vi.fn(), documents: vi.fn(), export: vi.fn() },
    updates: { check: vi.fn(), download: vi.fn(), install: vi.fn() },
    connections: { list: vi.fn(), save: vi.fn(), delete: vi.fn() },
    connectionFiles: { export: vi.fn(), import: vi.fn() },
    passwordPrompts: { answer: vi.fn() },
    openFile: vi.fn(),
    sessions: {
      test: vi.fn(),
      cancelTest: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      states: vi.fn(),
      authSupport: vi.fn(),
    },
    browse: {
      listDatabases: vi.fn(),
      listCollections: vi.fn(),
      find: vi.fn(),
      count: vi.fn(),
      cancel: vi.fn(),
      collectionStats: vi.fn(),
      listIndexes: vi.fn(),
      collectionOptions: vi.fn(),
    },
    schema: { sample: vi.fn() },
    schemaAnalysis: { analyze: vi.fn() },
    ops: { current: vi.fn(), serverStatus: vi.fn() },
    access: { users: vi.fn(), roles: vi.fn() },
    gridfs: { chooseFile: vi.fn(), upload: vi.fn(), download: vi.fn(), preview: vi.fn() },
    queries: {
      record: vi.fn(() => Promise.resolve()),
      listHistory: vi.fn(),
      deleteHistory: vi.fn(),
      clearConnectionHistory: vi.fn(() => Promise.resolve()),
      listSaved: vi.fn(),
      save: vi.fn(),
      deleteSaved: vi.fn(),
      deleteConnection: vi.fn(() => Promise.resolve()),
    },
    saveExportFile: vi.fn(),
    imports: { chooseFile: vi.fn(), inspect: vi.fn(), preview: vi.fn(), run: vi.fn() },
    dumps: { start: vi.fn() },
    restores: { choose: vi.fn(), preview: vi.fn(), run: vi.fn() },
    exporter: { export: vi.fn(), cancel: vi.fn() },
    jobs: { list: vi.fn(), cancel: vi.fn(), result: vi.fn() },
    scripts: { run: vi.fn(), historyRef: vi.fn() },
    watches: { start: vi.fn(), stop: vi.fn() },
    writes: {
      targetInfo: vi.fn(),
      updateDocument: vi.fn(),
      insertDocument: vi.fn(),
      deleteDocument: vi.fn(),
      bulkPreview: vi.fn(),
      bulkRun: vi.fn(),
      pipelinePreview: vi.fn(),
      pipelineRun: vi.fn(),
      scriptPreview: vi.fn(),
      scriptRun: vi.fn(),
      indexPreview: vi.fn(),
      indexRun: vi.fn(),
      killOp: vi.fn(),
      gridfsDelete: vi.fn(),
      cancel: vi.fn(),
      undoList: vi.fn(),
      undo: vi.fn(),
      forgetConnection: vi.fn(),
    },
    aggregate: { preview: vi.fn(), run: vi.fn(), count: vi.fn() },
    exportCode: vi.fn(),
    pipelines: {
      record: vi.fn(() => Promise.resolve()),
      listHistory: vi.fn(),
      deleteHistory: vi.fn(),
      clearConnectionHistory: vi.fn(() => Promise.resolve()),
      listSaved: vi.fn(),
      save: vi.fn(),
      deleteSaved: vi.fn(),
      deleteConnection: vi.fn(() => Promise.resolve()),
    },
    shells: {
      open: vi.fn(),
      evaluate: vi.fn(),
      stop: vi.fn(),
      restart: vi.fn(),
      close: vi.fn(),
      answerConfirm: vi.fn(),
      complete: vi.fn(),
      globals: vi.fn(),
    },
    shellHistory: {
      list: vi.fn(),
      delete: vi.fn(),
      forgetConnection: vi.fn(() => Promise.resolve()),
    },
    logger: makeLogger(),
    ...overrides,
  };
}

function makePing(handler?: IpcHandler<'system:ping'>, logger = makeLogger()) {
  const handlers = createHandlers(makeDeps({ logger }));
  return createIpcHandler('system:ping', handler ?? handlers['system:ping'], {
    logger,
    isTrustedSender: (url) => url === trusted.senderUrl,
  });
}

describe('app:copy-text', () => {
  it('puts the text on the clipboard, and refuses text over the limit before main sees it', async () => {
    const deps = makeDeps();
    const logger = makeLogger();
    const copy = createIpcHandler('app:copy-text', createHandlers(deps)['app:copy-text'], {
      logger,
      isTrustedSender: (url) => url === trusted.senderUrl,
    });
    await expect(copy(trusted, { text: 'Ann' })).resolves.toEqual({
      ok: true,
      data: { copied: true },
    });
    expect(deps.writeClipboard).toHaveBeenCalledWith('Ann');
    const huge = await copy(trusted, { text: 'x'.repeat(16 * 1024 * 1024 + 1) });
    expect(huge).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    expect(deps.writeClipboard).toHaveBeenCalledTimes(1);
  });
});

describe('createIpcHandler', () => {
  it('runs the handler for a valid request from a trusted sender', async () => {
    await expect(makePing()(trusted, { message: 'hi' })).resolves.toEqual({
      ok: true,
      data: { message: 'pong: hi', receivedAt: '2026-01-01T00:00:00.000Z' },
    });
  });

  it('rejects untrusted senders without calling the handler', async () => {
    const handler = vi.fn();
    const result = await makePing(handler)(
      { senderUrl: 'https://evil.example' },
      { message: 'hi' },
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects invalid payloads and never logs the payload', async () => {
    const logger = makeLogger();
    const handler = vi.fn();
    const result = await makePing(handler, logger)(trusted, { message: 'secret', extra: 1 });
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    expect(handler).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('secret');
  });

  it('converts handler exceptions into an INTERNAL error', async () => {
    const result = await makePing(() => {
      throw new Error('boom');
    })(trusted, { message: 'hi' });
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
  });

  it('refuses responses that break the contract', async () => {
    const badHandler = (() => ({ message: 1 })) as unknown as IpcHandler<'system:ping'>;
    const result = await makePing(badHandler)(trusted, { message: 'hi' });
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_RESPONSE' } });
  });
});

describe('UserFacingError', () => {
  it('reaches the renderer with its own code and message', async () => {
    const logger = makeLogger();
    const result = await makePing(() => {
      throw new UserFacingError('NOT_FOUND', 'This connection no longer exists.');
    }, logger)(trusted, { message: 'hi' });
    expect(result).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'This connection no longer exists.' },
    });
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe('app:get-info handler', () => {
  it('normalises unknown platforms and missing versions', () => {
    const handlers = createHandlers(
      makeDeps({
        appInfo: {
          name: 'Burrowly',
          version: '1.2.3',
          platform: 'freebsd',
          arch: 'arm64',
          versions: { node: '24.0.0' },
        },
      }),
    );
    expect(handlers['app:get-info'](undefined)).toMatchObject({
      platform: 'other',
      versions: { electron: 'unknown', chrome: 'unknown', node: '24.0.0' },
    });
  });
});

describe('query history handlers', () => {
  const connectionId = '11111111-1111-4111-8111-111111111111';
  const find = {
    requestId: '22222222-2222-4222-8222-222222222222',
    connectionId,
    database: 'app',
    collection: 'users',
    sort: [],
    skip: 0,
    limit: 50,
  };
  const page = { documents: [], hasMore: false, truncatedBySize: false };
  const query = { mode: 'script', script: 'find({ a: 1 })' } as const;

  it('records a query once its page is read, without passing it to the read', async () => {
    const deps = makeDeps();
    vi.mocked(deps.browse.find).mockResolvedValue(page);
    await expect(
      createHandlers(deps)['browse:find']({ ...find, recordHistory: query }),
    ).resolves.toEqual(page);
    expect(deps.browse.find).toHaveBeenCalledWith(find);
    expect(deps.queries.record).toHaveBeenCalledWith(find, query);
  });

  it('records nothing when the read fails or no history is asked for', async () => {
    const deps = makeDeps();
    vi.mocked(deps.browse.find).mockRejectedValueOnce(new Error('refused'));
    await expect(
      createHandlers(deps)['browse:find']({ ...find, recordHistory: query }),
    ).rejects.toThrow('refused');
    vi.mocked(deps.browse.find).mockResolvedValue(page);
    await createHandlers(deps)['browse:find'](find);
    expect(deps.queries.record).not.toHaveBeenCalled();
  });

  it('still returns the page when history cannot be written', async () => {
    const deps = makeDeps();
    vi.mocked(deps.browse.find).mockResolvedValue(page);
    vi.mocked(deps.queries.record).mockRejectedValue(
      Object.assign(new Error('disk full'), { code: 'ENOSPC' }),
    );
    await expect(
      createHandlers(deps)['browse:find']({ ...find, recordHistory: query }),
    ).resolves.toEqual(page);
    expect(deps.logger.warn).toHaveBeenCalledWith('queries.history_not_recorded', {
      code: 'ENOSPC',
    });
  });

  it('forgets a connection’s history when it is switched off, and all of it on delete', async () => {
    const deps = makeDeps();
    const handlers = createHandlers(deps);
    const stored = (rememberHistory: boolean) =>
      ({ profile: { id: connectionId, rememberHistory } }) as Awaited<
        ReturnType<HandlerDeps['connections']['save']>
      >;
    vi.mocked(deps.connections.save).mockResolvedValueOnce(stored(true));
    await handlers['connections:save']({} as never);
    expect(deps.queries.clearConnectionHistory).not.toHaveBeenCalled();
    expect(deps.pipelines.clearConnectionHistory).not.toHaveBeenCalled();
    vi.mocked(deps.connections.save).mockResolvedValueOnce(stored(false));
    await handlers['connections:save']({} as never);
    expect(deps.queries.clearConnectionHistory).toHaveBeenCalledWith(connectionId);
    expect(deps.pipelines.clearConnectionHistory).toHaveBeenCalledWith(connectionId);
    expect(deps.shellHistory.forgetConnection).toHaveBeenCalledTimes(1);
    // History is not sessions: switching it off leaves the session tabs as they are.
    expect(deps.querySessions.deleteConnection).not.toHaveBeenCalled();

    vi.mocked(deps.connections.delete).mockResolvedValue({ deleted: true });
    await handlers['connections:delete']({ id: connectionId });
    expect(deps.queries.deleteConnection).toHaveBeenCalledWith(connectionId);
    expect(deps.pipelines.deleteConnection).toHaveBeenCalledWith(connectionId);
    expect(deps.shellHistory.forgetConnection).toHaveBeenCalledTimes(2);
    expect(deps.shellHistory.forgetConnection).toHaveBeenLastCalledWith(connectionId);
    expect(deps.querySessions.deleteConnection).toHaveBeenCalledWith(connectionId);
  });
});

describe('session handlers', () => {
  const connectionId = '11111111-1111-4111-8111-111111111111';
  const id = '33333333-3333-4333-8333-333333333333';
  const shellTab = { kind: 'shell', connectionId, database: 'test', draft: 'db.stats()' } as const;
  const snapshot = { tabs: [shellTab], activeTab: 0 };

  it('pass each request to the session store', async () => {
    const deps = makeDeps();
    const handlers = createHandlers(deps);
    await handlers['sessions:list'](undefined);
    await handlers['sessions:create'](undefined);
    await handlers['sessions:open']({ id });
    await handlers['sessions:save']({ id, snapshot });
    await handlers['sessions:rename']({ id, name: 'Reports' });
    await handlers['sessions:delete']({ id });
    expect(deps.querySessions.list).toHaveBeenCalled();
    expect(deps.querySessions.create).toHaveBeenCalled();
    expect(deps.querySessions.open).toHaveBeenCalledWith(id);
    expect(deps.querySessions.save).toHaveBeenCalledWith(id, snapshot);
    expect(deps.querySessions.setName).toHaveBeenCalledWith(id, 'Reports');
    expect(deps.querySessions.delete).toHaveBeenCalledWith(id);
  });

  it('refuse a snapshot carrying more than a tab keeps, never logging it', async () => {
    const logger = makeLogger();
    const deps = makeDeps({ logger });
    const save = createIpcHandler('sessions:save', createHandlers(deps)['sessions:save'], {
      logger,
      isTrustedSender: (url) => url === trusted.senderUrl,
    });
    const leaky = {
      id,
      snapshot: {
        tabs: [{ ...shellTab, output: 'secret-output', uri: 'mongodb://u:p@h' }],
        activeTab: 0,
      },
    };
    await expect(save(trusted, leaky)).resolves.toMatchObject({
      ok: false,
      error: { code: 'INVALID_REQUEST' },
    });
    expect(deps.querySessions.save).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toMatch(/secret-output|u:p@h/);
  });
});

describe('pipeline history handlers', () => {
  const run = {
    requestId: '22222222-2222-4222-8222-222222222222',
    connectionId: '11111111-1111-4111-8111-111111111111',
    database: 'app',
    collection: 'users',
    pipeline: '[\n  { $match: { a: 1 } },\n]',
    skip: 0,
    limit: 50,
  };
  const page = { documents: [], hasMore: false, truncatedBySize: false };
  const raw = '[\n  { $match: { a: 1 } },\n  // { $limit: 5 },\n]';

  it('records the raw text once the first page is read, without passing it to the run', async () => {
    const deps = makeDeps();
    vi.mocked(deps.aggregate.run).mockResolvedValue(page);
    await expect(
      createHandlers(deps)['aggregate:run']({ ...run, recordHistory: raw }),
    ).resolves.toEqual(page);
    expect(deps.aggregate.run).toHaveBeenCalledWith(run);
    expect(deps.pipelines.record).toHaveBeenCalledWith(run, raw);
  });

  it('keeps a Script aggregate with the script statements, not the pipelines', async () => {
    const deps = makeDeps();
    vi.mocked(deps.aggregate.run).mockResolvedValue(page);
    const script = 'db.users.aggregate([{ $match: { a: 1 } }])';
    await createHandlers(deps)['aggregate:run']({ ...run, script, recordHistory: script });
    expect(deps.queries.record).toHaveBeenCalledWith(
      { ...run, script },
      { mode: 'script', script },
    );
    expect(deps.pipelines.record).not.toHaveBeenCalled();
  });

  it('records nothing when the run fails or no history is asked for', async () => {
    const deps = makeDeps();
    vi.mocked(deps.aggregate.run).mockRejectedValueOnce(new Error('refused'));
    await expect(
      createHandlers(deps)['aggregate:run']({ ...run, recordHistory: raw }),
    ).rejects.toThrow('refused');
    vi.mocked(deps.aggregate.run).mockResolvedValue(page);
    await createHandlers(deps)['aggregate:run'](run);
    expect(deps.pipelines.record).not.toHaveBeenCalled();
  });

  it('still returns the page when history cannot be written', async () => {
    const deps = makeDeps();
    vi.mocked(deps.aggregate.run).mockResolvedValue(page);
    vi.mocked(deps.pipelines.record).mockRejectedValue(
      Object.assign(new Error('disk full'), { code: 'ENOSPC' }),
    );
    await expect(
      createHandlers(deps)['aggregate:run']({ ...run, recordHistory: raw }),
    ).resolves.toEqual(page);
    expect(deps.logger.warn).toHaveBeenCalledWith('pipelines.history_not_recorded', {
      code: 'ENOSPC',
    });
  });
});

describe('script handlers', () => {
  const request = {
    requestId: '22222222-2222-4222-8222-222222222222',
    connectionId: '11111111-1111-4111-8111-111111111111',
    database: 'app',
    collection: 'users',
    statement: 'db.orders.countDocuments({ a: 1 })',
  };
  const result = { kind: 'value' as const, value: '{"$numberInt":"3"}', notices: [] };
  const ref = { connectionId: request.connectionId, database: 'app', collection: 'orders' };

  it('records the statement under the collection it reads once it has run', async () => {
    const deps = makeDeps();
    vi.mocked(deps.scripts.run).mockResolvedValue(result);
    vi.mocked(deps.scripts.historyRef).mockReturnValue(ref);
    await expect(
      createHandlers(deps)['script:run']({ ...request, recordHistory: true }),
    ).resolves.toEqual(result);
    expect(deps.scripts.run).toHaveBeenCalledWith(request);
    expect(deps.queries.record).toHaveBeenCalledWith(ref, {
      mode: 'script',
      script: request.statement,
    });
  });

  it('records nothing when the statement fails or no history is asked for', async () => {
    const deps = makeDeps();
    vi.mocked(deps.scripts.run).mockRejectedValueOnce(new Error('refused'));
    await expect(
      createHandlers(deps)['script:run']({ ...request, recordHistory: true }),
    ).rejects.toThrow('refused');
    vi.mocked(deps.scripts.run).mockResolvedValue(result);
    await createHandlers(deps)['script:run'](request);
    expect(deps.queries.record).not.toHaveBeenCalled();
  });
});

describe('script write handlers', () => {
  const request = {
    previewId: '22222222-2222-4222-8222-222222222222',
    requestId: '33333333-3333-4333-8333-333333333333',
  };
  const response = {
    operation: 'insertOne',
    target: { database: 'app', collection: 'users' },
    counts: { inserted: 1 },
    ids: ['{"$numberInt":"1"}'],
    moreIds: false,
  };
  const history = {
    ref: {
      connectionId: '11111111-1111-4111-8111-111111111111',
      database: 'app',
      collection: 'users',
    },
    statement: 'db.users.insertOne({ _id: 1 })',
  };

  it('records the statement once the write has run, and returns only its summary', async () => {
    const deps = makeDeps();
    vi.mocked(deps.writes.scriptRun).mockResolvedValue({ response, history });
    await expect(createHandlers(deps)['edit:script-run'](request)).resolves.toEqual(response);
    expect(deps.queries.record).toHaveBeenCalledWith(history.ref, {
      mode: 'script',
      script: history.statement,
    });
  });

  it('records nothing when the write fails', async () => {
    const deps = makeDeps();
    vi.mocked(deps.writes.scriptRun).mockRejectedValue(new Error('refused'));
    await expect(createHandlers(deps)['edit:script-run'](request)).rejects.toThrow('refused');
    expect(deps.queries.record).not.toHaveBeenCalled();
  });
});

describe('export handlers', () => {
  const request: ExportRequest = {
    exportId: '33333333-3333-4333-8333-333333333333',
    connectionId: '11111111-1111-4111-8111-111111111111',
    database: 'app',
    collection: 'users',
    query: { filter: '', projection: '', skip: 0, limit: 0 },
    sort: [],
    format: 'csv',
    jsonMode: 'relaxed',
    formulaProtection: true,
  };

  it('passes job requests to the job runner', async () => {
    const deps = makeDeps();
    const jobId = '00000000-0000-4000-8000-000000000001';
    vi.mocked(deps.jobs.list).mockReturnValue([]);
    vi.mocked(deps.jobs.cancel).mockReturnValue({ cancelled: true });
    const handlers = createHandlers(deps);
    expect(await handlers['jobs:list']({})).toEqual({ jobs: [] });
    expect(await handlers['jobs:cancel']({ jobId })).toEqual({ cancelled: true });
    await handlers['jobs:result']({ jobId });
    expect(deps.jobs.result).toHaveBeenCalledWith(jobId);
  });

  it('asks main for the file, never the renderer, and exports to it', async () => {
    const deps = makeDeps();
    vi.mocked(deps.saveExportFile).mockResolvedValue('/chosen/users.csv');
    vi.mocked(deps.exporter.export).mockResolvedValue({ path: '/chosen/users.csv', documents: 3 });
    await expect(createHandlers(deps)['export:start'](request)).resolves.toEqual({
      path: '/chosen/users.csv',
      documents: 3,
    });
    expect(deps.saveExportFile).toHaveBeenCalledWith('users', 'csv');
    expect(deps.exporter.export).toHaveBeenCalledWith(request, '/chosen/users.csv');
  });

  it('exports nothing when the Save dialog is closed', async () => {
    const deps = makeDeps();
    vi.mocked(deps.saveExportFile).mockResolvedValue(null);
    await expect(createHandlers(deps)['export:start'](request)).resolves.toEqual({
      path: null,
      documents: 0,
    });
    expect(deps.exporter.export).not.toHaveBeenCalled();
  });
});

describe('compare handlers', () => {
  const connectionId = '11111111-1111-4111-8111-111111111111';
  const compareId = '44444444-4444-4444-8444-444444444444';
  const side = { connectionId, database: 'db', collection: 'c' };

  it('pass requests to the compare service', async () => {
    const deps = makeDeps();
    const handlers = createHandlers(deps);
    const request = {
      compareId,
      left: side,
      right: side,
      options: { keyOrder: false, numberTypes: true },
    };
    await handlers['compare:start'](request);
    await handlers['compare:result']({ compareId, offset: 0, limit: 10 });
    await handlers['compare:documents']({ compareId, id: '{"$numberInt":"1"}' });
    await handlers['compare:export']({ compareId });
    expect(deps.compare.export).toHaveBeenCalledWith(compareId);
    expect(deps.compare.start).toHaveBeenCalledWith(request);
    expect(deps.compare.result).toHaveBeenCalledWith({ compareId, offset: 0, limit: 10 });
    expect(deps.compare.documents).toHaveBeenCalledWith(compareId, '{"$numberInt":"1"}');
  });

  it('refuse a side that is both a query and a pipeline, and a page too large', async () => {
    const logger = makeLogger();
    const deps = makeDeps({ logger });
    const options = { logger, isTrustedSender: (url?: string) => url === trusted.senderUrl };
    const start = createIpcHandler('compare:start', createHandlers(deps)['compare:start'], options);
    const both = {
      ...side,
      query: { filter: '', projection: '', sort: '', skip: 0, limit: 0 },
      pipeline: '[]',
    };
    await expect(
      start(trusted, {
        compareId,
        left: both,
        right: side,
        options: { keyOrder: false, numberTypes: true },
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    const result = createIpcHandler(
      'compare:result',
      createHandlers(deps)['compare:result'],
      options,
    );
    await expect(result(trusted, { compareId, offset: 0, limit: 501 })).resolves.toMatchObject({
      ok: false,
      error: { code: 'INVALID_REQUEST' },
    });
    expect(deps.compare.start).not.toHaveBeenCalled();
    expect(deps.compare.result).not.toHaveBeenCalled();
  });
});
