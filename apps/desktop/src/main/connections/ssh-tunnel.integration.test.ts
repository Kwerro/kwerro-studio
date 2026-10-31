// SPDX-License-Identifier: GPL-3.0-or-later

import { writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { type MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  defaultConnectionForm,
  type ConnectionProfile,
  type ConnectionSecrets,
  type ConnectionState,
  type SshTunnel,
} from '@burrowly/shared';
import { ConnectionService } from './connection-service';
import {
  SSH_KEY_PASSPHRASE,
  SSH_PASSWORD,
  SSH_USER,
  startTestSshServer,
  type TestSshServer,
} from './ssh-test-server';
import { makeLogger, useTempDir } from './test-helpers';
import { startMongod, startReplSet } from '../test-mongod';

/*
 * Connects through an in-process SSH bastion to real mongod processes.
 * `pnpm test:integration`; not part of `pnpm test`.
 */

let mongod: MongoMemoryServer;
let bastion: TestSshServer;

beforeAll(async () => {
  [mongod, bastion] = await Promise.all([startMongod(), startTestSshServer()]);
}, 120_000);

afterAll(async () => {
  await Promise.all([mongod?.stop(), bastion?.close()]);
});

const tempDir = useTempDir();

let counter = 0;
function profile(
  ssh: Partial<SshTunnel> = {},
  options: { port?: number; replicaSet?: string } = {},
): ConnectionProfile {
  counter += 1;
  return {
    id: `00000000-0000-4000-9000-${counter.toString().padStart(12, '0')}`,
    name: 'Tunnelled',
    folder: '',
    color: 'none',
    readOnly: false,
    rememberHistory: true,
    editorMode: 'form',
    connection: {
      ...defaultConnectionForm(),
      hosts: [{ host: '127.0.0.1', port: options.port ?? Number(new URL(mongod.getUri()).port) }],
      ...(options.replicaSet ? { replicaSet: options.replicaSet } : {}),
      options: [{ key: 'heartbeatFrequencyMS', value: '500' }],
    },
    ssh: {
      host: '127.0.0.1',
      port: bastion.port,
      username: SSH_USER,
      authMethod: 'password',
      ...ssh,
    },
    createdAt: '2026-10-30T00:00:00.000Z',
    updatedAt: '2026-10-30T00:00:00.000Z',
  };
}

const services: ConnectionService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.closeAll()));
});

function makeService(saved: { profile: ConnectionProfile; secrets?: ConnectionSecrets }[] = []) {
  const byId = new Map(
    saved.map((s) => [s.profile.id, { profile: s.profile, secrets: s.secrets ?? {} }]),
  );
  const states: ConnectionState[] = [];
  const pinned = new Map<string, string>();
  const logger = makeLogger();
  const service = new ConnectionService({
    store: {
      getWithSecrets: (id) => Promise.resolve(byId.get(id)),
      pinHostKey: (id, fingerprint) => {
        pinned.set(id, fingerprint);
        return Promise.resolve();
      },
    },
    logger,
    onStateChanged: (state) => states.push(state),
    timeoutMs: 5_000,
  });
  services.push(service);
  return { service, states, pinned, logger };
}

function test(service: ConnectionService, p: ConnectionProfile, secrets: ConnectionSecrets) {
  return service.test({ testId: crypto.randomUUID(), profile: { ...p, id: undefined }, secrets });
}

describe('SSH tunnel (integration)', () => {
  it('connects through the bastion and pins its host key on first use', async () => {
    const p = profile();
    const { service, pinned } = makeService([
      { profile: p, secrets: { sshPassword: SSH_PASSWORD } },
    ]);
    const forwardsBefore = bastion.forwards();

    const state = await service.connect({ id: p.id });
    expect(state).toMatchObject({ status: 'connected', server: { topology: 'standalone' } });
    expect(bastion.forwards()).toBeGreaterThan(forwardsBefore);
    expect(pinned.get(p.id)).toBe(bastion.fingerprint);

    await service.disconnect(p.id);
    await vi.waitFor(() => expect(bastion.clientCount()).toBe(0));
  });

  it('reports the host key from a test so the editor can pin it', async () => {
    const { service } = makeService();
    const result = await test(service, profile(), { sshPassword: SSH_PASSWORD });
    expect(result).toMatchObject({ ok: true, sshHostKeyFingerprint: bastion.fingerprint });
  });

  it('connects with a pinned key and does not re-pin it', async () => {
    const p = profile({ hostKeyFingerprint: bastion.fingerprint });
    const { service, pinned } = makeService([
      { profile: p, secrets: { sshPassword: SSH_PASSWORD } },
    ]);
    expect((await service.connect({ id: p.id })).status).toBe('connected');
    expect(pinned.size).toBe(0);
  });

  it('refuses a server whose host key does not match the pinned one', async () => {
    const { service } = makeService();
    const result = await test(
      service,
      profile({ hostKeyFingerprint: `SHA256:${'A'.repeat(43)}` }),
      { sshPassword: SSH_PASSWORD },
    );
    // The detail carries the key the server presented, for a "trust new key" prompt.
    expect(result).toEqual({
      ok: false,
      error: { code: 'SSH_HOST_KEY_MISMATCH', detail: bastion.fingerprint },
    });
  });

  it.each([
    ['a wrong SSH password', { sshPassword: 'wrong' }, 'SSH_AUTH_FAILED'],
    ['no SSH password', {}, 'MISSING_SECRET'],
  ] as const)('reports %s', async (_label, secrets, code) => {
    const { service } = makeService();
    const result = await test(service, profile(), secrets);
    expect(result).toMatchObject({ ok: false, error: { code } });
    expect(JSON.stringify(result)).not.toContain('wrong');
  });

  it('authenticates with an encrypted private key', async () => {
    const keyFile = join(await tempDir(), 'id_ed25519');
    await writeFile(keyFile, bastion.clientPrivateKey, { mode: 0o600 });
    const { service } = makeService();
    const p = profile({ authMethod: 'privateKey', privateKeyFile: keyFile });

    expect(await test(service, p, { sshPassphrase: SSH_KEY_PASSPHRASE })).toMatchObject({
      ok: true,
    });
    expect(await test(service, p, {})).toEqual({
      ok: false,
      error: { code: 'MISSING_SECRET', detail: 'sshPassphrase' },
    });
    expect(await test(service, p, { sshPassphrase: 'wrong' })).toMatchObject({
      ok: false,
      error: { code: 'SSH_AUTH_FAILED' },
    });
  });

  it('reports a missing private key file', async () => {
    const { service } = makeService();
    const result = await test(
      service,
      profile({ authMethod: 'privateKey', privateKeyFile: '/no/such/id_ed25519' }),
      {},
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'SSH_KEY_FILE_NOT_FOUND', detail: 'privateKeyFile' },
    });
  });

  it('reports an unreachable bastion', async () => {
    const { service } = makeService();
    const result = await test(service, profile({ port: 1 }), { sshPassword: SSH_PASSWORD });
    expect(result).toMatchObject({ ok: false, error: { code: 'SSH_FAILED' } });
  });

  it('cancels a test while the SSH handshake hangs', async () => {
    const sockets = new Set<Socket>();
    const hole = createServer((socket) => sockets.add(socket));
    await new Promise<void>((resolve) => hole.listen(0, '127.0.0.1', resolve));
    try {
      const { service } = makeService();
      const testId = crypto.randomUUID();
      const p = profile({ port: (hole.address() as { port: number }).port });
      const pending = service.test({
        testId,
        profile: { ...p, id: undefined },
        secrets: { sshPassword: SSH_PASSWORD },
      });
      await vi.waitFor(() => expect(sockets.size).toBe(1));
      expect(service.cancelTest(testId)).toEqual({ cancelled: true });
      expect(await pending).toEqual({ ok: false, error: { code: 'CANCELLED' } });
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => hole.close(resolve));
    }
  });

  it('reaches a replica set through the tunnel', async () => {
    const replSet = await startReplSet({ replSet: { count: 1 } });
    try {
      const port = Number(replSet.servers[0]?.instanceInfo?.port);
      const { service } = makeService();
      const result = await test(
        service,
        profile({}, { port, replicaSet: replSet.replSetOpts.name }),
        { sshPassword: SSH_PASSWORD },
      );
      expect(result).toMatchObject({ ok: true, server: { topology: 'replicaSet' } });
    } finally {
      await replSet.stop();
    }
  }, 60_000);

  it('re-opens the SSH connection after it drops, without user action', async () => {
    const p = profile();
    const { service, logger } = makeService([
      { profile: p, secrets: { sshPassword: SSH_PASSWORD } },
    ]);
    expect((await service.connect({ id: p.id })).status).toBe('connected');

    bastion.dropClients();
    await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledWith('ssh.closed'));
    // The driver's next attempt goes through the proxy, which reconnects SSH.
    await expect(service.client(p.id)?.db('admin').command({ ping: 1 })).resolves.toMatchObject({
      ok: 1,
    });
    expect(logger.info).toHaveBeenCalledWith('ssh.reconnected');
    expect(service.states()).toMatchObject([{ status: 'connected' }]);
  }, 45_000);
});
