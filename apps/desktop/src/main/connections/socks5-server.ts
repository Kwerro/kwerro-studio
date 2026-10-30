// SPDX-License-Identifier: GPL-3.0-or-later

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';

/*
 * A minimal SOCKS5 server (RFC 1928, CONNECT only) with username/password
 * authentication (RFC 1929). It listens on loopback with random credentials,
 * so only the driver this process configures can use it. Each CONNECT is
 * handed to `connect`, which opens the stream (an SSH channel) to the target.
 */

const VERSION = 5;
const AUTH_USERNAME_PASSWORD = 0x02;
const AUTH_NONE_ACCEPTABLE = 0xff;
const COMMAND_CONNECT = 0x01;
const ADDRESS_IPV4 = 0x01;
const ADDRESS_DOMAIN = 0x03;
const ADDRESS_IPV6 = 0x04;
const REPLY_SUCCEEDED = 0x00;
const REPLY_GENERAL_FAILURE = 0x01;
const REPLY_COMMAND_NOT_SUPPORTED = 0x07;
const REPLY_ADDRESS_NOT_SUPPORTED = 0x08;
/** How long a client may take to finish the handshake. */
const HANDSHAKE_TIMEOUT_MS = 10_000;

export interface Socks5Server {
  host: string;
  port: number;
  username: string;
  password: string;
  close(): Promise<void>;
}

export interface Socks5ServerOptions {
  connect(host: string, port: number): Promise<Duplex>;
  /** Called when `connect` fails, with the reason; the client just sees a failure reply. */
  onConnectError?(error: unknown): void;
}

/** Reads exactly `length` bytes at a time from a socket, buffering what arrives. */
class Reader {
  private buffered = Buffer.alloc(0);
  private waiting:
    { length: number; resolve: (data: Buffer) => void; reject: (error: Error) => void } | undefined;
  private failed: Error | undefined;

  constructor(socket: Socket) {
    socket.on('data', (chunk: Buffer) => {
      this.buffered = Buffer.concat([this.buffered, chunk]);
      this.flush();
    });
    socket.on('close', () => this.fail(new Error('socket closed')));
    socket.on('error', (error) => this.fail(error));
  }

  read(length: number): Promise<Buffer> {
    if (this.failed) return Promise.reject(this.failed);
    return new Promise((resolve, reject) => {
      this.waiting = { length, resolve, reject };
      this.flush();
    });
  }

  /** Whatever arrived beyond the handshake; forwarded to the target. */
  rest(): Buffer {
    const rest = this.buffered;
    this.buffered = Buffer.alloc(0);
    return rest;
  }

  private flush(): void {
    if (!this.waiting || this.buffered.length < this.waiting.length) return;
    const { length, resolve } = this.waiting;
    this.waiting = undefined;
    const data = this.buffered.subarray(0, length);
    this.buffered = this.buffered.subarray(length);
    resolve(data);
  }

  private fail(error: Error): void {
    this.failed ??= error;
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.reject(error);
  }
}

function sameSecret(given: Buffer, expected: Buffer): boolean {
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function reply(socket: Socket, code: number): void {
  // Bound address is not meaningful here; report 0.0.0.0:0 as most servers do.
  socket.write(Buffer.from([VERSION, code, 0x00, ADDRESS_IPV4, 0, 0, 0, 0, 0, 0]));
}

async function readTarget(
  reader: Reader,
): Promise<{ host: string; port: number } | { unsupported: number }> {
  const [version, command, , addressType] = await reader.read(4);
  if (version !== VERSION) throw new Error('bad version');
  let host: string;
  if (addressType === ADDRESS_IPV4) {
    host = [...(await reader.read(4))].join('.');
  } else if (addressType === ADDRESS_DOMAIN) {
    const [length = 0] = await reader.read(1);
    host = (await reader.read(length)).toString('utf8');
  } else if (addressType === ADDRESS_IPV6) {
    const bytes = await reader.read(16);
    const groups: string[] = [];
    for (let i = 0; i < 16; i += 2) groups.push(bytes.readUInt16BE(i).toString(16));
    host = groups.join(':');
  } else {
    return { unsupported: REPLY_ADDRESS_NOT_SUPPORTED };
  }
  const port = (await reader.read(2)).readUInt16BE(0);
  if (command !== COMMAND_CONNECT) return { unsupported: REPLY_COMMAND_NOT_SUPPORTED };
  return { host, port };
}

async function handle(
  socket: Socket,
  credentials: { username: Buffer; password: Buffer },
  options: Socks5ServerOptions,
): Promise<void> {
  const reader = new Reader(socket);
  const timer = setTimeout(() => socket.destroy(), HANDSHAKE_TIMEOUT_MS);
  try {
    // Greeting: offer of authentication methods. Only username/password is accepted.
    const [version, methodCount = 0] = await reader.read(2);
    if (version !== VERSION) throw new Error('bad version');
    const methods = await reader.read(methodCount);
    if (!methods.includes(AUTH_USERNAME_PASSWORD)) {
      socket.end(Buffer.from([VERSION, AUTH_NONE_ACCEPTABLE]));
      return;
    }
    socket.write(Buffer.from([VERSION, AUTH_USERNAME_PASSWORD]));

    const [authVersion, userLength = 0] = await reader.read(2);
    const username = await reader.read(userLength);
    const [passwordLength = 0] = await reader.read(1);
    const password = await reader.read(passwordLength);
    // Evaluate both so timing does not reveal which one was wrong.
    const userOk = sameSecret(username, credentials.username);
    const passwordOk = sameSecret(password, credentials.password);
    if (authVersion !== 0x01 || !userOk || !passwordOk) {
      socket.end(Buffer.from([0x01, 0x01]));
      return;
    }
    socket.write(Buffer.from([0x01, 0x00]));

    const target = await readTarget(reader);
    if ('unsupported' in target) {
      reply(socket, target.unsupported);
      socket.end();
      return;
    }

    let upstream: Duplex;
    try {
      upstream = await options.connect(target.host, target.port);
    } catch (error: unknown) {
      options.onConnectError?.(error);
      if (!socket.destroyed) {
        reply(socket, REPLY_GENERAL_FAILURE);
        socket.end();
      }
      return;
    }
    clearTimeout(timer);
    if (socket.destroyed) {
      upstream.destroy();
      return;
    }
    reply(socket, REPLY_SUCCEEDED);
    socket.removeAllListeners('data');
    const early = reader.rest();
    if (early.length > 0) upstream.write(early);
    socket.pipe(upstream).pipe(socket);
    upstream.on('error', () => socket.destroy());
    upstream.on('close', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
  } catch {
    socket.destroy();
  } finally {
    clearTimeout(timer);
  }
}

/** Starts the proxy on an ephemeral loopback port. */
export async function startSocks5Server(options: Socks5ServerOptions): Promise<Socks5Server> {
  const username = randomBytes(16).toString('hex');
  const password = randomBytes(32).toString('hex');
  const credentials = { username: Buffer.from(username), password: Buffer.from(password) };
  const sockets = new Set<Socket>();

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    void handle(socket, credentials, options);
  });
  const host = '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  return {
    host,
    port: (server.address() as { port: number }).port,
    username,
    password,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
