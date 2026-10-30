// SPDX-License-Identifier: GPL-3.0-or-later

import { createConnection, createServer, type Server } from 'node:net';
import { PassThrough, type Duplex } from 'node:stream';
import { SocksClient } from 'socks';
import { afterEach, describe, expect, it } from 'vitest';
import { startSocks5Server, type Socks5Server } from './socks5-server';

const opened: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((resource) => resource.close()));
});

/** A TCP server that answers every line with `echo:<line>`. */
async function echoServer(): Promise<number> {
  const server: Server = createServer((socket) => {
    socket.on('data', (data) => socket.write(`echo:${data.toString()}`));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  opened.push({ close: () => new Promise((resolve) => server.close(() => resolve())) });
  return (server.address() as { port: number }).port;
}

async function proxy(
  connect: (host: string, port: number) => Promise<Duplex>,
): Promise<Socks5Server> {
  const server = await startSocks5Server({ connect });
  opened.push(server);
  return server;
}

function dial(
  server: Socks5Server,
  destination: { host: string; port: number },
  password = server.password,
) {
  return SocksClient.createConnection({
    command: 'connect',
    destination,
    timeout: 2_000,
    proxy: {
      host: server.host,
      port: server.port,
      type: 5,
      userId: server.username,
      password,
    },
  });
}

describe('startSocks5Server', () => {
  it('forwards an authenticated CONNECT to the stream `connect` opens', async () => {
    const echoPort = await echoServer();
    const targets: string[] = [];
    const server = await proxy((host, port) => {
      targets.push(`${host}:${port}`);
      return Promise.resolve(createConnection(echoPort, '127.0.0.1'));
    });

    const { socket } = await dial(server, { host: 'db.internal', port: 27017 });
    const reply = new Promise<string>((resolve) =>
      socket.once('data', (d: Buffer) => resolve(d.toString())),
    );
    socket.write('hello');
    expect(await reply).toBe('echo:hello');
    expect(targets).toEqual(['db.internal:27017']);
    socket.destroy();
  });

  it('listens on loopback with random credentials', async () => {
    const [a, b] = await Promise.all([
      proxy(() => Promise.reject(new Error('unused'))),
      proxy(() => Promise.reject(new Error('unused'))),
    ]);
    expect(a.host).toBe('127.0.0.1');
    expect(a.username).not.toBe(b.username);
    expect(a.password).not.toBe(b.password);
    expect(a.password.length).toBeGreaterThanOrEqual(32);
  });

  it('refuses a wrong password without calling `connect`', async () => {
    let called = false;
    const server = await proxy(() => {
      called = true;
      return Promise.resolve(new PassThrough());
    });
    await expect(dial(server, { host: 'h', port: 1 }, 'wrong')).rejects.toThrow();
    expect(called).toBe(false);
  });

  it('refuses clients that do not offer username/password auth', async () => {
    const server = await proxy(() => Promise.resolve(new PassThrough()));
    await expect(
      SocksClient.createConnection({
        command: 'connect',
        destination: { host: 'h', port: 1 },
        timeout: 2_000,
        proxy: { host: server.host, port: server.port, type: 5 },
      }),
    ).rejects.toThrow();
  });

  it('reports a failure when the target cannot be reached', async () => {
    const errors: unknown[] = [];
    const server = await startSocks5Server({
      connect: () => Promise.reject(new Error('unreachable')),
      onConnectError: (error) => errors.push(error),
    });
    opened.push(server);
    await expect(dial(server, { host: '10.0.0.1', port: 27017 })).rejects.toThrow();
    expect(errors).toHaveLength(1);
  });
});
