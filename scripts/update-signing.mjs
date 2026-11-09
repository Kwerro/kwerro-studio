#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Burrowly's update signatures (Ed25519), on top of electron-updater's hash
 * and the platforms' code signatures. See apps/desktop/src/main/updates/
 * update-signature.ts, which checks what this signs; keep the two in step.
 *
 *   node scripts/update-signing.mjs generate <private-key-file>
 *     Makes a key pair. The private key is written to the file, readable by
 *     you only; keep it out of the repository and put it in the release
 *     environment's UPDATE_SIGNING_KEY secret. The public key is printed: it
 *     goes into apps/desktop/src/main/updates/update-key.ts.
 *
 *   node scripts/update-signing.mjs sign <file>...
 *     Writes <file>.sig for each file, with the private key (PEM) read from
 *     the UPDATE_SIGNING_KEY environment variable. Never prints the key.
 */

import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

export const UPDATE_SIGNATURE_CONTEXT = 'burrowly-update-v1';

export function signedMessage(fileName, sha512) {
  return Buffer.from(`${UPDATE_SIGNATURE_CONTEXT}\n${fileName}\n${sha512}\n`, 'utf8');
}

export function sha512Of(path) {
  return createHash('sha512').update(readFileSync(path)).digest('base64');
}

/** The signature (base64) of a file under its published name. */
export function signFile(path, privateKeyPem) {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The update key must be Ed25519.');
  return sign(null, signedMessage(basename(path), sha512Of(path)), key).toString('base64');
}

function main([command, ...args]) {
  if (command === 'generate' && args.length === 1) {
    const [file] = args;
    if (existsSync(file)) throw new Error(`${file} exists; choose a new file.`);
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    console.log(publicKey.export({ type: 'spki', format: 'pem' }));
    return;
  }
  if (command === 'sign' && args.length > 0) {
    const pem = process.env['UPDATE_SIGNING_KEY'];
    if (!pem) throw new Error('UPDATE_SIGNING_KEY is not set.');
    for (const file of args) {
      writeFileSync(`${file}.sig`, `${signFile(file, pem)}\n`);
      console.log(`Signed ${basename(file)}`);
    }
    return;
  }
  console.error('Usage: update-signing.mjs generate <private-key-file> | sign <file>...');
  process.exit(2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
