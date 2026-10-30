// SPDX-License-Identifier: GPL-3.0-or-later

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Duplex } from 'node:stream';
import { Client, utils, type ConnectConfig } from 'ssh2';
import type { ConnectionSecrets, SshTunnel } from '@burrowly/shared';
import type { Logger } from '../logger';
import { ConnectionFailure } from './connection-errors';
import { startSocks5Server } from './socks5-server';

const KEEPALIVE_INTERVAL_MS = 15_000;
const KEEPALIVE_COUNT_MAX = 3;

/** The driver's SOCKS5 proxy options for a running tunnel. */
export interface ProxyOptions {
  proxyHost: string;
  proxyPort: number;
  proxyUsername: string;
  proxyPassword: string;
}

export interface OpenTunnel {
  proxy: ProxyOptions;
  /** The SSH server's host key, as `SHA256:<base64>`, for pinning. */
  hostKeyFingerprint: string;
  close(): Promise<void>;
}

export interface OpenSshTunnelOptions {
  ssh: SshTunnel;
  secrets: ConnectionSecrets;
  timeoutMs: number;
  /** Aborting before the tunnel is up cancels the attempt. */
  signal: AbortSignal;
  logger: Logger;
}

/** OpenSSH's fingerprint format: unpadded base64 of the key's SHA-256. */
export function hostKeyFingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

/** Builds the auth part of the SSH config, with checks that need no network. */
async function authConfig(
  ssh: SshTunnel,
  secrets: ConnectionSecrets,
): Promise<Pick<ConnectConfig, 'password' | 'privateKey' | 'passphrase' | 'agent'>> {
  switch (ssh.authMethod) {
    case 'password':
      if (!secrets.sshPassword) throw new ConnectionFailure('MISSING_SECRET', 'sshPassword');
      return { password: secrets.sshPassword };
    case 'agent': {
      const agent = process.platform === 'win32' ? 'pageant' : process.env['SSH_AUTH_SOCK'];
      if (!agent) {
        throw new ConnectionFailure(
          'SSH_FAILED',
          'No SSH agent is running (SSH_AUTH_SOCK is unset).',
        );
      }
      return { agent };
    }
    case 'privateKey': {
      if (!ssh.privateKeyFile) {
        throw new ConnectionFailure('INVALID_CONFIGURATION', 'privateKeyFile');
      }
      let privateKey: Buffer;
      try {
        privateKey = await readFile(ssh.privateKeyFile);
      } catch {
        throw new ConnectionFailure('SSH_KEY_FILE_NOT_FOUND', 'privateKeyFile');
      }
      const passphrase = secrets.sshPassphrase;
      const parsed = utils.parseKey(privateKey, passphrase);
      if (parsed instanceof Error) {
        if (!passphrase && /passphrase/i.test(parsed.message)) {
          throw new ConnectionFailure('MISSING_SECRET', 'sshPassphrase');
        }
        if (passphrase) {
          throw new ConnectionFailure(
            'SSH_AUTH_FAILED',
            'The passphrase does not unlock the private key.',
          );
        }
        throw new ConnectionFailure(
          'INVALID_CONFIGURATION',
          'The private key file is not a supported key.',
        );
      }
      return passphrase ? { privateKey, passphrase } : { privateKey };
    }
  }
}

interface SshClientError extends Error {
  level?: string;
}

/**
 * Opens an SSH connection to the bastion and a local SOCKS5 proxy that
 * forwards every driver connection through it. Works for every topology,
 * since the driver dials each server (by name) through the proxy and the
 * bastion resolves and connects to it.
 *
 * The host key is pinned: a profile with a fingerprint only connects to a
 * server presenting that key. Without one, the key presented is accepted and
 * returned so the caller can pin it (trust on first use).
 *
 * If the SSH connection drops, the next driver connection through the proxy
 * reconnects it, so the driver's own retries recover the session.
 */
export async function openSshTunnel(options: OpenSshTunnelOptions): Promise<OpenTunnel> {
  const { ssh, secrets, timeoutMs, logger } = options;
  const auth = await authConfig(ssh, secrets);
  let pinned = ssh.hostKeyFingerprint;
  let closed = false;
  const lifetime = new AbortController();

  const connectSsh = (signal: AbortSignal): Promise<{ client: Client; fingerprint: string }> =>
    new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new ConnectionFailure('CANCELLED'));
        return;
      }
      const client = new Client();
      let presented: string | undefined;
      const onAbort = (): void => {
        client.end();
        reject(new ConnectionFailure('CANCELLED'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      // Errors after the handshake surface as 'close'; never let one go unhandled.
      client.on('error', (error: SshClientError) => {
        signal.removeEventListener('abort', onAbort);
        client.end();
        if (presented && pinned && presented !== pinned) {
          reject(new ConnectionFailure('SSH_HOST_KEY_MISMATCH', presented));
        } else if (error.level === 'client-authentication') {
          reject(new ConnectionFailure('SSH_AUTH_FAILED', error.message));
        } else {
          reject(new ConnectionFailure('SSH_FAILED', error.message));
        }
      });
      client.once('ready', () => {
        signal.removeEventListener('abort', onAbort);
        resolve({ client, fingerprint: presented ?? '' });
      });
      client.connect({
        host: ssh.host,
        port: ssh.port,
        username: ssh.username,
        ...auth,
        readyTimeout: timeoutMs,
        keepaliveInterval: KEEPALIVE_INTERVAL_MS,
        keepaliveCountMax: KEEPALIVE_COUNT_MAX,
        hostVerifier: (key: Buffer) => {
          presented = hostKeyFingerprint(key);
          return pinned === undefined || presented === pinned;
        },
      });
    });

  const first = await connectSsh(options.signal);
  pinned = first.fingerprint;
  logger.info('ssh.connected', { pinned: ssh.hostKeyFingerprint !== undefined });

  /** The SSH client in use, until it closes. */
  let active: Client | undefined;
  /** A reconnect in progress, shared by every forward waiting for it. */
  let connecting: Promise<Client> | undefined;
  const clients = new Set<Client>();
  const track = (client: Client): Client => {
    clients.add(client);
    active = client;
    client.once('close', () => {
      clients.delete(client);
      if (active === client) active = undefined;
      if (!closed) logger.warn('ssh.closed');
    });
    return client;
  };
  track(first.client);

  /** The live SSH client, reconnecting if the last one dropped. */
  const ensureClient = (): Promise<Client> => {
    if (active) return Promise.resolve(active);
    connecting ??= connectSsh(lifetime.signal)
      .then(({ client }) => {
        logger.info('ssh.reconnected');
        return track(client);
      })
      .finally(() => {
        connecting = undefined;
      });
    return connecting;
  };

  let socks;
  try {
    socks = await startSocks5Server({
      connect: async (host, port) => {
        const client = await ensureClient();
        return new Promise<Duplex>((resolve, reject) => {
          client.forwardOut('127.0.0.1', 0, host, port, (error, channel) => {
            if (error) reject(error);
            else resolve(channel);
          });
        });
      },
      onConnectError: (error) => {
        const code = error instanceof ConnectionFailure ? error.code : 'SSH_FORWARD_FAILED';
        logger.warn('ssh.forward_failed', { code });
      },
    });
  } catch (error: unknown) {
    first.client.end();
    throw error;
  }

  return {
    proxy: {
      proxyHost: socks.host,
      proxyPort: socks.port,
      proxyUsername: socks.username,
      proxyPassword: socks.password,
    },
    hostKeyFingerprint: first.fingerprint,
    close: async () => {
      if (closed) return;
      closed = true;
      lifetime.abort();
      await socks.close();
      for (const client of clients) client.end();
    },
  };
}
