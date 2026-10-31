// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AWSCredentialProvider } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ConnectionAuth } from '@burrowly/shared';
import { createAwsCredentialProvider, type AwsSdk } from './aws-credentials';
import { classifyConnectionError } from './connection-errors';

const KEYS = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'secret-key' };

function fakeSdk(provider: AWSCredentialProvider): AwsSdk & {
  fromNodeProviderChain: ReturnType<typeof vi.fn>;
  fromIni: ReturnType<typeof vi.fn>;
} {
  return { fromNodeProviderChain: vi.fn(() => provider), fromIni: vi.fn(() => provider) };
}

describe('createAwsCredentialProvider', () => {
  it('uses the access key ID from the form and the saved secret key', async () => {
    const auth: ConnectionAuth = {
      mechanism: 'MONGODB-AWS',
      username: KEYS.accessKeyId,
      aws: { source: 'accessKeys' },
    };
    await expect(createAwsCredentialProvider(auth, { password: 'secret-key' })()).resolves.toEqual(
      KEYS,
    );
    await expect(
      createAwsCredentialProvider(auth, { password: 'secret-key', awsSessionToken: 'tok' })(),
    ).resolves.toEqual({ ...KEYS, sessionToken: 'tok' });
  });

  it('asks the SDK for the named profile, or the default chain', () => {
    const sdk = fakeSdk(() => Promise.resolve(KEYS));
    createAwsCredentialProvider(
      { mechanism: 'MONGODB-AWS', aws: { source: 'profile', profile: 'prod' } },
      {},
      sdk,
    );
    expect(sdk.fromIni).toHaveBeenCalledWith({ profile: 'prod' });
    createAwsCredentialProvider({ mechanism: 'MONGODB-AWS' }, {}, sdk);
    expect(sdk.fromNodeProviderChain).toHaveBeenCalledOnce();
  });

  it('looks credentials up once until they are about to expire', async () => {
    const lookup = vi.fn(() =>
      Promise.resolve({ ...KEYS, expiration: new Date(Date.now() + 60 * 60_000) }),
    );
    const provider = createAwsCredentialProvider({ mechanism: 'MONGODB-AWS' }, {}, fakeSdk(lookup));
    await provider();
    await provider();
    expect(lookup).toHaveBeenCalledOnce();

    vi.useFakeTimers({ now: Date.now() + 56 * 60_000 });
    try {
      await provider();
      expect(lookup).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a failed lookup', async () => {
    const lookup = vi
      .fn<AWSCredentialProvider>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(KEYS);
    const provider = createAwsCredentialProvider({ mechanism: 'MONGODB-AWS' }, {}, fakeSdk(lookup));
    await expect(provider()).rejects.toThrow('offline');
    await expect(provider()).resolves.toEqual(KEYS);
  });
});

describe('createAwsCredentialProvider with the real SDK', () => {
  const saved = { ...process.env };
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'burrowly-aws-'));
    writeFileSync(
      join(dir, 'config'),
      [
        '[profile burrowly-test-sso]',
        'sso_session = burrowly-test-session',
        'sso_account_id = 123456789012',
        'sso_role_name = Dev',
        '',
        '[sso-session burrowly-test-session]',
        'sso_start_url = https://burrowly-test.awsapps.com/start',
        'sso_region = us-east-1',
      ].join('\n'),
    );
    writeFileSync(
      join(dir, 'credentials'),
      `[burrowly-test-keys]\naws_access_key_id = ${KEYS.accessKeyId}\naws_secret_access_key = ${KEYS.secretAccessKey}\n`,
    );
    // Only these files count: no environment keys, no instance metadata.
    process.env['AWS_CONFIG_FILE'] = join(dir, 'config');
    process.env['AWS_SHARED_CREDENTIALS_FILE'] = join(dir, 'credentials');
    process.env['AWS_EC2_METADATA_DISABLED'] = 'true';
    delete process.env['AWS_PROFILE'];
    delete process.env['AWS_ACCESS_KEY_ID'];
    delete process.env['AWS_SECRET_ACCESS_KEY'];
    delete process.env['AWS_SESSION_TOKEN'];
  });

  afterAll(() => {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  });

  const profile = (name: string): ConnectionAuth => ({
    mechanism: 'MONGODB-AWS',
    aws: { source: 'profile', profile: name },
  });

  it('reads a named profile, even when the environment holds other keys', async () => {
    process.env['AWS_ACCESS_KEY_ID'] = 'AKIAOTHEROTHEROTHER0';
    process.env['AWS_SECRET_ACCESS_KEY'] = 'other';
    try {
      const credentials = await createAwsCredentialProvider(profile('burrowly-test-keys'), {})();
      expect(credentials).toMatchObject(KEYS);
    } finally {
      delete process.env['AWS_ACCESS_KEY_ID'];
      delete process.env['AWS_SECRET_ACCESS_KEY'];
    }
  });

  it('reports a missing profile as AWS_CREDENTIALS_NOT_FOUND', async () => {
    const error: unknown = await createAwsCredentialProvider(
      profile('burrowly-missing'),
      {},
    )().catch((e: unknown) => e);
    expect(classifyConnectionError(error).code).toBe('AWS_CREDENTIALS_NOT_FOUND');
  });

  it('reports an SSO profile without a session as AWS_SSO_LOGIN_REQUIRED', async () => {
    const error: unknown = await createAwsCredentialProvider(
      profile('burrowly-test-sso'),
      {},
    )().catch((e: unknown) => e);
    expect(classifyConnectionError(error).code).toBe('AWS_SSO_LOGIN_REQUIRED');
  });
});
