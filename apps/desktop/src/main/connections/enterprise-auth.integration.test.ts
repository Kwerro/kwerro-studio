// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type MongoMemoryServer } from 'mongodb-memory-server';
import type { AWSCredentialProvider } from 'mongodb';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  defaultConnectionForm,
  type ConnectionAuth,
  type ConnectionSecrets,
  type TestConnectionResult,
} from '@burrowly/shared';
import { ConnectionService, type ConnectionServiceOptions } from './connection-service';
import { makeLogger } from './test-helpers';
import { startMongod } from '../test-mongod';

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
  server = await startMongod();
}, 120_000);
afterAll(async () => {
  await server?.stop();
});

const services: ConnectionService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.closeAll()));
});

function makeService(options: Partial<ConnectionServiceOptions> = {}) {
  const logger = makeLogger();
  const service = new ConnectionService({
    store: {
      getWithSecrets: () => Promise.resolve(undefined),
      pinHostKey: () => Promise.resolve(),
    },
    logger,
    onStateChanged: () => undefined,
    timeoutMs: 3_000,
    ...options,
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
      rememberHistory: true,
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
      awsSdk: { fromNodeProviderChain: () => lookup, fromIni: () => lookup },
    });
    const result = await test(service, { mechanism: 'MONGODB-AWS', aws: { source: 'default' } });
    expect(result.ok).toBe(false);
    expect(lookup).toHaveBeenCalledOnce();
  });

  it('reports missing credentials before contacting the server', async () => {
    const { service } = makeService({
      awsSdk: {
        fromNodeProviderChain: () => () =>
          Promise.reject(
            Object.assign(new Error('Could not load credentials from any providers'), {
              name: 'CredentialsProviderError',
            }),
          ),
        fromIni: () => () => Promise.reject(new Error('unused')),
      },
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

describe('Kerberos (integration)', () => {
  const PRINCIPAL = 'alice@BURROWLY.TEST';
  const PASSWORD = 'kerberos-principal-password';
  const savedCache = process.env['KRB5CCNAME'];
  let dir: string;

  beforeAll(() => {
    // An empty credentials cache, so the result never depends on who runs the tests.
    dir = mkdtempSync(join(tmpdir(), 'burrowly-krb5-'));
    process.env['KRB5CCNAME'] = `FILE:${join(dir, 'ccache')}`;
  });
  afterAll(() => {
    if (savedCache === undefined) delete process.env['KRB5CCNAME'];
    else process.env['KRB5CCNAME'] = savedCache;
    rmSync(dir, { recursive: true, force: true });
  });

  const notInstalled = () => {
    throw Object.assign(new Error("Cannot find module 'kerberos'"), { code: 'MODULE_NOT_FOUND' });
  };

  it('loads the real module and reports what it supports', () => {
    const { service } = makeService({ platform: 'linux' });
    expect(service.authSupport()).toEqual({
      kerberos: { available: true, passwordSignIn: false },
    });
  });

  it('reports a missing ticket from the real library as KERBEROS_FAILED', async () => {
    const { service, logger } = makeService();
    const result = await test(service, { mechanism: 'GSSAPI', username: PRINCIPAL });
    expect(result).toMatchObject({ ok: false, error: { code: 'KERBEROS_FAILED' } });
    expect(exposed(result, logger)).not.toContain(PASSWORD);
  });

  it('reports a build without the module only when GSSAPI is chosen', async () => {
    const { service, logger } = makeService({ loadKerberos: notInstalled });
    // Other mechanisms never load it.
    await expect(test(service, { mechanism: 'none' })).resolves.toMatchObject({ ok: true });
    expect(logger.warn).not.toHaveBeenCalled();

    // Port 1 refuses connections: reaching it would give CONNECTION_REFUSED instead.
    const result = await test(service, { mechanism: 'GSSAPI', username: PRINCIPAL }, {}, 1);
    expect(result).toEqual({
      ok: false,
      error: { code: 'KERBEROS_UNAVAILABLE', detail: 'notInstalled' },
    });
    expect(service.authSupport().kerberos).toEqual({
      available: false,
      reason: 'notInstalled',
      passwordSignIn: expect.any(Boolean) as boolean,
    });
  });

  it('asks for the principal', async () => {
    const { service } = makeService();
    const result = await test(service, { mechanism: 'GSSAPI' }, {}, 1);
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_CONFIGURATION' } });
  });

  it('refuses password sign-in where only tickets work', async () => {
    const { service } = makeService({ platform: 'darwin' });
    const result = await test(
      service,
      { mechanism: 'GSSAPI', username: PRINCIPAL, kerberos: { credential: 'password' } },
      { password: PASSWORD },
      1,
    );
    expect(result).toEqual({ ok: false, error: { code: 'KERBEROS_PASSWORD_UNSUPPORTED' } });
  });

  it('asks for the principal password where password sign-in works', async () => {
    const { service } = makeService({ platform: 'win32' });
    const result = await test(
      service,
      { mechanism: 'GSSAPI', username: PRINCIPAL, kerberos: { credential: 'password' } },
      {},
      1,
    );
    expect(result).toEqual({ ok: false, error: { code: 'MISSING_SECRET', detail: 'password' } });
  });

  it('never exposes the principal password when sign-in fails', async () => {
    // Treated as Windows, so the password reaches the driver and the library.
    const { service, logger } = makeService({ platform: 'win32' });
    const result = await test(
      service,
      { mechanism: 'GSSAPI', username: PRINCIPAL, kerberos: { credential: 'password' } },
      { password: PASSWORD },
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'KERBEROS_FAILED' } });
    expect(exposed(result, logger)).not.toContain(PASSWORD);
  });
});

/*
 * A real Kerberos sign-in against tools/kerberos-lab. Runs only when asked:
 * start the lab, get a ticket with `kinit alice@BURROWLY.LAB` (KRB5_CONFIG
 * pointing at the lab's krb5.conf), then run with BURROWLY_KERBEROS_LAB=1.
 */
describe.skipIf(!process.env['BURROWLY_KERBEROS_LAB'])('Kerberos lab (manual)', () => {
  it('signs in with the ticket from kinit', async () => {
    const { service, logger } = makeService({ timeoutMs: 10_000 });
    const result = await service.test({
      testId: crypto.randomUUID(),
      profile: {
        name: 'Kerberos lab',
        folder: '',
        color: 'none',
        readOnly: false,
        rememberHistory: true,
        editorMode: 'form',
        connection: {
          ...defaultConnectionForm(),
          // The lab's service principal is mongodb/localhost: connect by that name.
          hosts: [{ host: 'localhost', port: 27097 }],
          auth: { mechanism: 'GSSAPI', username: 'alice@BURROWLY.LAB' },
        },
      },
      secrets: {},
    });
    expect(result).toMatchObject({ ok: true, server: { topology: 'standalone' } });
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
