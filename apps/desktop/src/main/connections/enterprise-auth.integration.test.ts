// SPDX-License-Identifier: GPL-3.0-or-later

import { MongoMemoryServer } from 'mongodb-memory-server';
import type { AWSCredentialProvider } from 'mongodb';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  defaultConnectionForm,
  type ConnectionAuth,
  type ConnectionSecrets,
  type TestConnectionResult,
} from '@burrowly/shared';
import type { AwsSdk } from './aws-credentials';
import { ConnectionService } from './connection-service';
import { makeLogger } from './test-helpers';

/*
 * AWS IAM and Kerberos against a real community mongod. The community server
 * supports neither mechanism, so these prove everything up to the server's
 * answer: settings reach the driver, credentials are looked up (and only
 * once), failures are classified, and no credential reaches a detail or a log.
 * Full sign-in is covered by the manual checklist in docs/manual-testing.
 */

const ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE';
const SECRET_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const SESSION_TOKEN = 'FwoGZXIvYXdzEXAMPLESESSIONTOKEN';

let server: MongoMemoryServer;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
}, 120_000);
afterAll(async () => {
  await server?.stop();
});

const services: ConnectionService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.closeAll()));
});

function makeService(awsSdk?: AwsSdk) {
  const logger = makeLogger();
  const service = new ConnectionService({
    store: {
      getWithSecrets: () => Promise.resolve(undefined),
      pinHostKey: () => Promise.resolve(),
    },
    logger,
    onStateChanged: () => undefined,
    timeoutMs: 3_000,
    ...(awsSdk ? { awsSdk } : {}),
  });
  services.push(service);
  return { service, logger };
}

function test(
  service: ConnectionService,
  auth: ConnectionAuth,
  secrets: ConnectionSecrets = {},
  port = Number(new URL(server.getUri()).port),
): Promise<TestConnectionResult> {
  return service.test({
    testId: crypto.randomUUID(),
    profile: {
      name: 'Test',
      folder: '',
      color: 'none',
      readOnly: false,
      editorMode: 'form',
      connection: { ...defaultConnectionForm(), hosts: [{ host: '127.0.0.1', port }], auth },
    },
    secrets,
  });
}

/** Everything a failure exposes: its detail and every log call. */
function exposed(result: TestConnectionResult, logger: ReturnType<typeof makeLogger>): string {
  return JSON.stringify([
    result,
    ...Object.values(logger).map((fn: ReturnType<typeof vi.fn>) => fn.mock.calls),
  ]);
}

describe('AWS IAM (integration)', () => {
  it('hands access keys to the driver without putting them in the URI', async () => {
    const { service, logger } = makeService();
    const result = await test(
      service,
      { mechanism: 'MONGODB-AWS', username: ACCESS_KEY_ID, aws: { source: 'accessKeys' } },
      { password: SECRET_KEY, awsSessionToken: SESSION_TOKEN },
    );
    // The driver accepted the settings and the community server refused the mechanism.
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('AUTH_MECHANISM_UNAVAILABLE');
    const text = exposed(result, logger);
    for (const secret of [ACCESS_KEY_ID, SECRET_KEY, SESSION_TOKEN]) {
      expect(text).not.toContain(secret);
    }
  });

  it('looks credentials up once for the check and the driver together', async () => {
    const lookup = vi.fn<AWSCredentialProvider>(() =>
      Promise.resolve({ accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_KEY }),
    );
    const { service } = makeService({
      fromNodeProviderChain: () => lookup,
      fromIni: () => lookup,
    });
    const result = await test(service, { mechanism: 'MONGODB-AWS', aws: { source: 'default' } });
    expect(result.ok).toBe(false);
    expect(lookup).toHaveBeenCalledOnce();
  });

  it('reports missing credentials before contacting the server', async () => {
    const { service } = makeService({
      fromNodeProviderChain: () => () =>
        Promise.reject(
          Object.assign(new Error('Could not load credentials from any providers'), {
            name: 'CredentialsProviderError',
          }),
        ),
      fromIni: () => () => Promise.reject(new Error('unused')),
    });
    // Port 1 refuses connections: reaching it would give CONNECTION_REFUSED instead.
    const result = await test(service, { mechanism: 'MONGODB-AWS' }, {}, 1);
    expect(result).toMatchObject({ ok: false, error: { code: 'AWS_CREDENTIALS_NOT_FOUND' } });
  });

  it('asks for the secret access key when none is saved', async () => {
    const { service } = makeService();
    const result = await test(service, {
      mechanism: 'MONGODB-AWS',
      username: ACCESS_KEY_ID,
      aws: { source: 'accessKeys' },
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'MISSING_SECRET', detail: 'password' },
    });
  });
});
