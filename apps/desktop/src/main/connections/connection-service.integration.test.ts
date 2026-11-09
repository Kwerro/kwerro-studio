// SPDX-License-Identifier: GPL-3.0-or-later

import { createServer, type Server, type Socket } from 'node:net';
import { type MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  defaultConnectionForm,
  type ConnectionForm,
  type ConnectionProfile,
  type ConnectionSecrets,
  type ConnectionState,
} from '@burrowly/shared';
import { ConnectionService } from './connection-service';
import { makeLogger } from './test-helpers';
import { startMongod } from '../test-mongod';

/*
 * Runs against real mongod processes from mongodb-memory-server (downloaded
 * on first use). `pnpm test:integration`; not part of `pnpm test`.
 */

const ROOT_USER = 'burrowly-root';
const ROOT_PASSWORD = 'correct horse';

let open: MongoMemoryServer;
let secured: MongoMemoryServer;

beforeAll(async () => {
  [open, secured] = await Promise.all([
    startMongod(),
    startMongod({
      auth: { enable: true, customRootName: ROOT_USER, customRootPwd: ROOT_PASSWORD },
    }),
  ]);
}, 120_000);

afterAll(async () => {
  await Promise.all([open?.stop(), secured?.stop()]);
});

let counter = 0;
function newId(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${counter.toString().padStart(12, '0')}`;
}

function portOf(server: MongoMemoryServer): number {
  return Number(new URL(server.getUri()).port);
}

function form(port: number, overrides: Partial<ConnectionForm> = {}): ConnectionForm {
  return { ...defaultConnectionForm(), hosts: [{ host: '127.0.0.1', port }], ...overrides };
}

function profile(connection: ConnectionForm): ConnectionProfile {
  return {
    id: newId(),
    name: 'Test',
    folder: '',
    color: 'none',
    readOnly: false,
    rememberHistory: true,
    editorMode: 'form',
    connection,
    createdAt: '2026-10-30T00:00:00.000Z',
    updatedAt: '2026-10-30T00:00:00.000Z',
  };
}

const services: ConnectionService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.closeAll()));
});

function makeService(
  saved: { profile: ConnectionProfile; secrets?: ConnectionSecrets }[] = [],
  timeoutMs = 3_000,
) {
  const byId = new Map(
    saved.map((s) => [s.profile.id, { profile: s.profile, secrets: s.secrets ?? {} }]),
  );
  const states: ConnectionState[] = [];
  const service = new ConnectionService({
    store: {
      getWithSecrets: (id) => Promise.resolve(byId.get(id)),
      pinHostKey: () => Promise.resolve(),
    },
    logger: makeLogger(),
    onStateChanged: (state) => states.push(state),
    timeoutMs,
  });
  services.push(service);
  return { service, states };
}

function scram(port: number, extra: Partial<ConnectionForm> = {}): ConnectionForm {
  return form(port, {
    auth: { mechanism: 'DEFAULT', username: ROOT_USER, authSource: 'admin' },
    ...extra,
  });
}

/** A TCP server that accepts connections and never answers, like a hung host. */
async function blackHole(): Promise<{ port: number; close(): Promise<void> }> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => sockets.add(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as { port: number }).port,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

describe('ConnectionService (integration)', () => {
  it('connects, reports server info and state changes, and disconnects', async () => {
    const p = profile(form(portOf(open)));
    const { service, states } = makeService([{ profile: p }]);

    const state = await service.connect({ id: p.id });
    expect(state).toMatchObject({ status: 'connected', server: { topology: 'standalone' } });
    expect(state.server?.version).toMatch(/^\d+\.\d+/);
    expect(service.client(p.id)).toBeDefined();
    expect(service.states()).toEqual([state]);

    await service.disconnect(p.id);
    expect(states.map((s) => s.status)).toEqual(['connecting', 'connected', 'disconnected']);
    expect(service.client(p.id)).toBeUndefined();
  });

  it('shares one attempt between concurrent connect calls', async () => {
    const p = profile(form(portOf(open)));
    const { service, states } = makeService([{ profile: p }]);
    const [a, b] = await Promise.all([
      service.connect({ id: p.id }),
      service.connect({ id: p.id }),
    ]);
    expect(a).toEqual(b);
    expect(states.filter((s) => s.status === 'connecting')).toHaveLength(1);
  });

  it('authenticates with a saved password, and with a one-time password', async () => {
    const saved = profile(scram(portOf(secured)));
    const unsaved = profile(scram(portOf(secured)));
    const { service } = makeService([
      { profile: saved, secrets: { password: ROOT_PASSWORD } },
      { profile: unsaved },
    ]);
    expect((await service.connect({ id: saved.id })).status).toBe('connected');
    expect(
      (await service.connect({ id: unsaved.id, secrets: { password: ROOT_PASSWORD } })).status,
    ).toBe('connected');
  });

  it.each([
    ['a wrong password', { password: 'wrong' }, 'AUTH_FAILED'],
    ['no password at all', {}, 'MISSING_SECRET'],
  ] as const)('reports %s', async (_label, secrets, code) => {
    const p = profile(scram(portOf(secured)));
    const { service } = makeService([{ profile: p, secrets }]);
    const state = await service.connect({ id: p.id });
    expect(state).toMatchObject({ status: 'error', error: { code } });
    expect(JSON.stringify(state)).not.toContain('wrong');
  });

  it('tests unsaved settings without creating a session', async () => {
    const { service, states } = makeService();
    const draft = { ...profile(scram(portOf(secured))), id: undefined };
    const result = await service.test({
      testId: newId(),
      profile: draft,
      secrets: { password: ROOT_PASSWORD },
    });
    expect(result).toMatchObject({ ok: true, server: { topology: 'standalone' } });
    expect(states).toEqual([]);
  });

  it('reports a refused connection', async () => {
    const hole = await blackHole();
    const port = hole.port;
    await hole.close(); // Nothing listens on this port any more.
    const { service } = makeService();
    const result = await service.test({
      testId: newId(),
      profile: profile(form(port)),
      secrets: {},
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'CONNECTION_REFUSED' } });
  });

  it('reports an unknown host', async () => {
    // A slow resolver can take longer than 3 s to say a name does not exist, which the
    // driver would report as a time-out: allow it the time a real connection test has.
    const { service } = makeService([], 15_000);
    const connection = { ...defaultConnectionForm(), hosts: [{ host: 'burrowly-test.invalid' }] };
    const result = await service.test({
      testId: newId(),
      profile: profile(connection),
      secrets: {},
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'HOST_NOT_FOUND' } });
  }, 30_000);

  it('reports a missing TLS file before touching the network', async () => {
    const { service } = makeService();
    const connection = form(portOf(open), {
      tls: { ...defaultConnectionForm().tls, mode: 'on', caFile: '/no/such/ca.pem' },
    });
    const result = await service.test({
      testId: newId(),
      profile: profile(connection),
      secrets: {},
    });
    expect(result).toEqual({
      ok: false,
      error: { code: 'TLS_FILE_NOT_FOUND', detail: 'tlsCAFile' },
    });
  });

  it('cancels a test against a host that never answers', async () => {
    const hole = await blackHole();
    try {
      const { service } = makeService();
      const testId = newId();
      const pending = service.test({ testId, profile: profile(form(hole.port)), secrets: {} });
      await vi.waitFor(() => expect(service.cancelTest(testId)).toEqual({ cancelled: true }));
      const started = Date.now();
      expect(await pending).toEqual({ ok: false, error: { code: 'CANCELLED' } });
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      await hole.close();
    }
  });

  it('times out against a host that never answers', async () => {
    const hole = await blackHole();
    try {
      const { service } = makeService();
      const result = await service.test({
        testId: newId(),
        profile: profile(form(hole.port)),
        secrets: {},
      });
      expect(result).toMatchObject({ ok: false, error: { code: 'TIMEOUT' } });
    } finally {
      await hole.close();
    }
  }, 15_000);

  it('disconnecting while connecting stops the attempt', async () => {
    const hole = await blackHole();
    try {
      const p = profile(form(hole.port));
      const { service, states } = makeService([{ profile: p }]);
      const pending = service.connect({ id: p.id });
      await vi.waitFor(() => expect(states.at(-1)?.status).toBe('connecting'));
      await service.disconnect(p.id);
      expect(await pending).toEqual({ id: p.id, status: 'disconnected' });
      expect(service.states()).toEqual([]);
    } finally {
      await hole.close();
    }
  });

  it('reports reconnecting while the server is down and recovers on its own', async () => {
    const server = await startMongod();
    try {
      const p = profile(
        form(portOf(server), { options: [{ key: 'heartbeatFrequencyMS', value: '500' }] }),
      );
      const { service, states } = makeService([{ profile: p }]);
      expect((await service.connect({ id: p.id })).status).toBe('connected');

      await server.stop({ doCleanup: false });
      await vi.waitFor(() => expect(states.at(-1)?.status).toBe('reconnecting'), {
        timeout: 15_000,
        interval: 100,
      });

      await server.start(true);
      await vi.waitFor(() => expect(states.at(-1)?.status).toBe('connected'), {
        timeout: 20_000,
        interval: 100,
      });
    } finally {
      await server.stop();
    }
  }, 60_000);

  it('rejects connecting to a profile that does not exist', async () => {
    const { service, states } = makeService();
    const id = newId();
    await expect(service.connect({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(states.at(-1)).toEqual({ id, status: 'disconnected' });
    expect(service.states()).toEqual([]);
  });
});
