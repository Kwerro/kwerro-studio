// SPDX-License-Identifier: GPL-3.0-or-later

import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';

/**
 * Updates are signed in CI with Burrowly's Ed25519 key, on top of the hash
 * electron-updater checks and the platforms' code signatures. The signature
 * covers this message: a context, the file's published name and its SHA-512
 * (base64, as `latest*.yml` writes it). scripts/update-signing.mjs signs the
 * same message; keep the two in step.
 */
export const UPDATE_SIGNATURE_CONTEXT = 'burrowly-update-v1';

export function signedMessage(fileName: string, sha512: string): Buffer {
  return Buffer.from(`${UPDATE_SIGNATURE_CONTEXT}\n${fileName}\n${sha512}\n`, 'utf8');
}

/** A file's SHA-512 in base64, read as a stream. */
export async function fileSha512(path: string): Promise<string> {
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('base64');
}

/** An Ed25519 signature is 64 bytes: base64 of exactly that, nothing else. */
const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/;

/**
 * Whether `signature` (base64) signs this file's hash under its published
 * name, with the public key (PEM). Any malformed input is simply false.
 */
export function verifyUpdateSignature({
  fileName,
  sha512,
  signature,
  publicKeyPem,
}: {
  fileName: string;
  sha512: string;
  signature: string;
  publicKeyPem: string;
}): boolean {
  const text = signature.trim();
  if (!SIGNATURE.test(text)) return false;
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') return false;
    return verify(null, signedMessage(fileName, sha512), key, Buffer.from(text, 'base64'));
  } catch {
    return false;
  }
}
