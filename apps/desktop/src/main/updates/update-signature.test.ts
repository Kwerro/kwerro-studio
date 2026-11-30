// SPDX-License-Identifier: GPL-3.0-or-later

import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { useTempDir } from '../connections/test-helpers';
import { fileSha512, signedMessage, verifyUpdateSignature } from './update-signature';

const tempDir = useTempDir();
const pem = (
  key: { export(options: { type: 'spki' | 'pkcs8'; format: 'pem' }): string | Buffer },
  type: 'spki' | 'pkcs8',
) => key.export({ type, format: 'pem' }).toString();
const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: pem(publicKey, 'spki'),
    privateKeyPem: pem(privateKey, 'pkcs8'),
    privateKey,
  };
};
const SCRIPT = join(__dirname, '../../../../../scripts/update-signing.mjs');

describe('update signatures', () => {
  it('accepts a file signed by the script with the matching key', async () => {
    const dir = await tempDir();
    const file = join(dir, 'Kwerro-Studio-1.2.3-mac-universal.zip');
    writeFileSync(file, Buffer.alloc(300_000, 7));
    const { publicKeyPem, privateKeyPem } = pair();
    execFileSync(process.execPath, [SCRIPT, 'sign', file], {
      env: { ...process.env, UPDATE_SIGNING_KEY: privateKeyPem },
    });
    const signature = readFileSync(`${file}.sig`, 'utf8');
    const sha512 = await fileSha512(file);
    expect(
      verifyUpdateSignature({
        fileName: 'Kwerro-Studio-1.2.3-mac-universal.zip',
        sha512,
        signature,
        publicKeyPem,
      }),
    ).toBe(true);
  });

  it('refuses another key, another name, another file, and malformed input', () => {
    const { publicKeyPem, privateKey } = pair();
    const other = pair();
    const sha512 = Buffer.alloc(64, 1).toString('base64');
    const signature = sign(null, signedMessage('a.zip', sha512), privateKey).toString('base64');
    const check = (overrides: Partial<Parameters<typeof verifyUpdateSignature>[0]>) =>
      verifyUpdateSignature({ fileName: 'a.zip', sha512, signature, publicKeyPem, ...overrides });
    expect(check({})).toBe(true);
    expect(check({ publicKeyPem: other.publicKeyPem })).toBe(false);
    expect(check({ fileName: 'b.zip' })).toBe(false);
    expect(check({ sha512: Buffer.alloc(64, 2).toString('base64') })).toBe(false);
    expect(check({ signature: 'not a signature' })).toBe(false);
    expect(check({ signature: `${signature}AA` })).toBe(false);
    expect(check({ publicKeyPem: 'not a key' })).toBe(false);
    expect(check({ publicKeyPem: '' })).toBe(false);
  });

  it('refuses a key that is not Ed25519', () => {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const { privateKey } = pair();
    const sha512 = Buffer.alloc(64, 1).toString('base64');
    const signature = sign(null, signedMessage('a.zip', sha512), privateKey).toString('base64');
    expect(
      verifyUpdateSignature({
        fileName: 'a.zip',
        sha512,
        signature,
        publicKeyPem: pem(publicKey, 'spki'),
      }),
    ).toBe(false);
  });

  it('hashes a file as latest.yml writes it (SHA-512, base64)', async () => {
    const dir = await tempDir();
    const file = join(dir, 'x.bin');
    writeFileSync(file, 'abc');
    expect(await fileSha512(file)).toBe(
      '3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw==',
    );
  });
});
