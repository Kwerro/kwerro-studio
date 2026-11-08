// SPDX-License-Identifier: GPL-3.0-or-later

import { connect } from 'node:net';
import { Server, utils, type Connection } from 'ssh2';
import { hostKeyFingerprint } from './ssh-tunnel';

/*
 * An in-process SSH server for tests: password and public-key auth, and
 * direct-tcpip forwarding (what `ssh -L` and the tunnel use). Not part of the
 * app; only tests import it.
 */

export const SSH_USER = 'bastion';
export const SSH_PASSWORD = 'open sesame';
export const SSH_KEY_PASSPHRASE = 'key passphrase';

export interface TestSshServer {
  port: number;
  /** The host key's fingerprint, as the tunnel reports it. */
  fingerprint: string;
  /** The client's private key, encrypted with `SSH_KEY_PASSPHRASE`. */
  clientPrivateKey: string;
  /** How many forwarded connections were opened, to prove traffic went through. */
  forwards(): number;
  /** Open SSH connections. */
  clientCount(): number;
  /** Drops every SSH connection, as a network blip would. */
  dropClients(): void;
  close(): Promise<void>;
}

/** The length an ed25519 public key's blob gives its key: `string "ssh-ed25519"`, then the key. */
function publicKeyLength(publicKey: string): number {
  return Buffer.from(publicKey.split(' ')[1] ?? '', 'base64').readUInt32BE(
    4 + 'ssh-ed25519'.length,
  );
}

/**
 * ssh2 1.17 strips every leading zero byte of a new ed25519 public key, not only the bit
 * string's padding, so 1 key in 256 comes out short and cannot be parsed. Those are made again.
 */
function ed25519KeyPair(options?: utils.KeyPairOptions): utils.KeyPairReturn {
  for (;;) {
    const pair = utils.generateKeyPairSync('ed25519', options);
    if (publicKeyLength(pair.public) === 32) return pair;
  }
}

export async function startTestSshServer(): Promise<TestSshServer> {
  const hostKey = ed25519KeyPair();
  const clientKey = ed25519KeyPair({
    passphrase: SSH_KEY_PASSPHRASE,
    cipher: 'aes256-ctr',
    rounds: 4,
  });
  const allowedKey = utils.parseKey(clientKey.public);
  const parsedHostKey = utils.parseKey(hostKey.private);
  if (allowedKey instanceof Error) throw allowedKey;
  if (parsedHostKey instanceof Error) throw parsedHostKey;

  const clients = new Set<Connection>();
  let forwards = 0;

  const server = new Server({ hostKeys: [hostKey.private] }, (client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('error', () => undefined);
    client.on('authentication', (ctx) => {
      if (ctx.username !== SSH_USER) {
        ctx.reject();
        return;
      }
      if (ctx.method === 'password' && ctx.password === SSH_PASSWORD) {
        ctx.accept();
        return;
      }
      if (
        ctx.method === 'publickey' &&
        ctx.key.algo === allowedKey.type &&
        ctx.key.data.equals(allowedKey.getPublicSSH())
      ) {
        // Without a signature the client is only asking whether the key would do.
        if (
          !ctx.signature ||
          allowedKey.verify(ctx.blob ?? Buffer.alloc(0), ctx.signature, ctx.hashAlgo)
        ) {
          ctx.accept();
          return;
        }
      }
      ctx.reject(['password', 'publickey']);
    });
    client.on('ready', () => {
      client.on('tcpip', (accept, reject, info) => {
        const target = connect(info.destPort, info.destIP);
        target.once('error', () => reject());
        target.once('connect', () => {
          forwards += 1;
          const channel = accept();
          channel.pipe(target).pipe(channel);
          channel.on('close', () => target.destroy());
          target.on('close', () => channel.close());
        });
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as { port: number }).port,
    fingerprint: hostKeyFingerprint(parsedHostKey.getPublicSSH()),
    clientPrivateKey: clientKey.private,
    forwards: () => forwards,
    clientCount: () => clients.size,
    dropClients: () => {
      for (const client of clients) client.end();
    },
    close: () => {
      for (const client of clients) client.end();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
