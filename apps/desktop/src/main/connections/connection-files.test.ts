// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionProfile, SaveConnectionRequest, StoredConnection } from '@burrowly/shared';
import { ConnectionFiles } from './connection-files';
import { makeLogger } from './test-helpers';

const id = '11111111-1111-4111-8111-111111111111';
const profile: ConnectionProfile = {
  id,
  name: 'Local',
  folder: '',
  color: 'none',
  readOnly: false,
  rememberHistory: true,
  editorMode: 'form',
  connection: {
    scheme: 'mongodb',
    hosts: [{ host: 'localhost', port: 27017 }],
    auth: { mechanism: 'SCRAM-SHA-256', username: 'ann' },
    tls: { mode: 'default', allowInvalidCertificates: false, allowInvalidHostnames: false },
    options: [],
  },
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'burrowly-connection-files-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function makeFiles(target: string | null, source: string | null = null) {
  const saved: SaveConnectionRequest[] = [];
  const store = {
    list: vi.fn(() =>
      Promise.resolve({
        connections: [{ profile, savedSecrets: {} } as unknown as StoredConnection],
        secretStorage: 'secure' as const,
      }),
    ),
    save: vi.fn((request: SaveConnectionRequest) => {
      saved.push(request);
      return Promise.resolve({} as StoredConnection);
    }),
    getWithSecrets: vi.fn((wanted: string) =>
      Promise.resolve(wanted === id ? { profile, secrets: { password: 'hunter2' } } : undefined),
    ),
  };
  const logger = makeLogger();
  const files = new ConnectionFiles({
    store,
    logger,
    chooseTarget: () => Promise.resolve(target),
    chooseSource: () => Promise.resolve(source),
    now: () => new Date('2026-11-11T00:00:00.000Z'),
  });
  return { files, store, saved, logger };
}

describe('ConnectionFiles.export', () => {
  it('writes a file only the user can read, without secrets unless asked', async () => {
    const path = join(dir, 'out.json');
    // An existing file is narrowed too: writeFile's mode applies only to new files.
    writeFileSync(path, 'old', { mode: 0o644 });
    const { files, logger } = makeFiles(path);
    await expect(
      files.export({ ids: [id], format: 'burrowly', includeSecrets: false }),
    ).resolves.toEqual({
      path,
      count: 1,
      lossy: 0,
    });
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, 'utf8')).not.toContain('hunter2');
    await files.export({ ids: [id], format: 'uris', includeSecrets: true });
    expect(readFileSync(path, 'utf8')).toBe(
      'mongodb://ann:hunter2@localhost:27017/?authMechanism=SCRAM-SHA-256\n',
    );
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain('hunter2');
  });

  it('writes nothing when the Save dialog is cancelled, and refuses unknown connections', async () => {
    const { files } = makeFiles(null);
    await expect(
      files.export({ ids: [id], format: 'compass', includeSecrets: false }),
    ).resolves.toEqual({
      path: null,
      count: 0,
      lossy: 0,
    });
    await expect(
      files.export({
        ids: ['22222222-2222-4222-8222-222222222222'],
        format: 'compass',
        includeSecrets: false,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('ConnectionFiles.import', () => {
  it('saves every connection read under a free name, with its secrets', async () => {
    const path = join(dir, 'in.txt');
    writeFileSync(path, 'mongodb://ann:pw@localhost:27017\nnope\nmongodb://other:27017\n');
    const { files, saved } = makeFiles(null, path);
    const result = await files.import();
    expect(result).toEqual({
      path,
      format: 'uris',
      imported: 2,
      withoutSecrets: 0,
      renamed: 0,
      skipped: [{ entry: 'line 2', problem: 'invalid' }],
    });
    expect(saved[0]).toMatchObject({
      profile: { name: 'localhost:27017', editorMode: 'uri' },
      secrets: { password: 'pw' },
    });
    expect(saved[0]?.profile).not.toHaveProperty('id');
  });

  it('renames a connection whose name is taken, never replacing it', async () => {
    const path = join(dir, 'in.json');
    writeFileSync(
      path,
      JSON.stringify({
        type: 'Compass Connections',
        connections: [
          { connectionOptions: { connectionString: 'mongodb://a' }, favorite: { name: 'Local' } },
          { connectionOptions: { connectionString: 'mongodb://b' }, favorite: { name: 'Local' } },
        ],
      }),
    );
    const { files, saved } = makeFiles(null, path);
    await expect(files.import()).resolves.toMatchObject({ imported: 2, renamed: 2 });
    expect(saved.map((request) => request.profile.name)).toEqual(['Local (2)', 'Local (3)']);
  });

  it('reads nothing when cancelled, and refuses a file over 4 MB', async () => {
    await expect(makeFiles(null, null).files.import()).resolves.toMatchObject({
      path: null,
      imported: 0,
    });
    const path = join(dir, 'big.txt');
    writeFileSync(path, 'x'.repeat(4 * 1024 * 1024 + 1));
    const { files, saved } = makeFiles(null, path);
    await expect(files.import()).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(saved).toEqual([]);
  });
});
