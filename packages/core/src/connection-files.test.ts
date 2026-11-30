// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { ConnectionProfile } from '@kwerro/shared';
import {
  freeConnectionName,
  readConnectionFile,
  writeConnectionFile,
  type ExportedConnection,
} from './connection-files';

const now = new Date('2026-11-11T10:00:00.000Z');

const parse = (text: string) =>
  JSON.parse(text) as { type: string; connections: Record<string, unknown>[] };

const profile = (change: Partial<ConnectionProfile> = {}): ConnectionProfile => ({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Prod',
  folder: 'Team/EU',
  color: 'red',
  readOnly: true,
  rememberHistory: false,
  editorMode: 'form',
  connection: {
    scheme: 'mongodb',
    hosts: [
      { host: 'db1.example.com', port: 27017 },
      { host: 'db2.example.com', port: 27018 },
    ],
    replicaSet: 'rs0',
    auth: { mechanism: 'SCRAM-SHA-256', username: 'ann', authSource: 'admin' },
    tls: { mode: 'on', allowInvalidCertificates: false, allowInvalidHostnames: false },
    options: [{ key: 'appName', value: 'kwerro' }],
  },
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-02T00:00:00.000Z',
  ...change,
});

const withSecret: ExportedConnection = {
  profile: profile(),
  secrets: { password: 'p@ss:w/rd', sshPassword: 'stale' },
};
const tunnelled: ExportedConnection = {
  profile: profile({
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Tunnel',
    ssh: { host: 'bastion', port: 22, username: 'ops', authMethod: 'agent' },
  }),
  secrets: {},
};

describe('writeConnectionFile', () => {
  it('writes no secret unless asked, in any format', () => {
    for (const format of ['kwerro', 'compass', 'uris'] as const) {
      const { text } = writeConnectionFile([withSecret], format, { includeSecrets: false, now });
      expect(text).not.toContain('p@ss');
      expect(text).not.toContain('p%40ss');
      expect(text).not.toContain('stale');
    }
  });

  it('writes the secrets a profile uses when asked, never stale ones', () => {
    const kwerro = writeConnectionFile([withSecret], 'kwerro', { includeSecrets: true, now });
    expect(parse(kwerro.text).connections[0]?.['secrets']).toEqual({ password: 'p@ss:w/rd' });
    const uris = writeConnectionFile([withSecret], 'uris', { includeSecrets: true, now });
    expect(uris.text).toContain('ann:p%40ss%3Aw%2Frd@');
  });

  it('writes Compass files as Compass does, and counts what a connection string cannot hold', () => {
    const { text, lossy } = writeConnectionFile([withSecret, tunnelled], 'compass', {
      includeSecrets: false,
      now,
    });
    const file = parse(text);
    const uri = writeConnectionFile([withSecret], 'uris', {
      includeSecrets: false,
      now,
    }).text.trim();
    expect(uri).toMatch(/^mongodb:\/\/ann@db1/);
    expect(file).toMatchObject({ type: 'Compass Connections', version: { $numberInt: '1' } });
    expect(file.connections[0]).toEqual({
      id: withSecret.profile.id,
      connectionOptions: { connectionString: uri },
      favorite: { name: 'Prod' },
      lastUsed: { $date: { $numberLong: String(Date.parse('2026-11-02T00:00:00.000Z')) } },
    });
    expect(lossy).toBe(1);
    expect(writeConnectionFile([tunnelled], 'kwerro', { includeSecrets: false, now }).lossy).toBe(
      0,
    );
  });
});

describe('readConnectionFile', () => {
  it('reads back a Kwerro file whole: folders, colours, tunnels and secrets', () => {
    const { text } = writeConnectionFile([withSecret, tunnelled], 'kwerro', {
      includeSecrets: true,
      now,
    });
    const read = readConnectionFile(text);
    expect(read.format).toBe('kwerro');
    expect(read.skipped).toEqual([]);
    expect(read.entries[0]).toEqual({
      draft: {
        name: 'Prod',
        folder: 'Team/EU',
        color: 'red',
        readOnly: true,
        rememberHistory: false,
        editorMode: 'form',
        connection: withSecret.profile.connection,
      },
      secrets: { password: 'p@ss:w/rd' },
    });
    expect(read.entries[1]?.draft.ssh).toEqual(tunnelled.profile.ssh);
  });

  it('reads a file exported before the rename from Burrowly', () => {
    const { text } = writeConnectionFile([withSecret], 'kwerro', { includeSecrets: true, now });
    const file = JSON.parse(text) as { type: string };
    file.type = 'Burrowly Connections';
    const read = readConnectionFile(JSON.stringify(file));
    expect(read.format).toBe('kwerro');
    expect(read.skipped).toEqual([]);
    expect(read.entries[0]?.draft.name).toBe('Prod');
  });

  it('reads a Compass file, with the password in its connection string', () => {
    const { text } = writeConnectionFile([withSecret], 'compass', { includeSecrets: true, now });
    const read = readConnectionFile(text);
    expect(read).toMatchObject({ format: 'compass', withoutSecrets: 0, skipped: [] });
    expect(read.entries[0]).toMatchObject({
      draft: {
        name: 'Prod',
        editorMode: 'uri',
        connection: { hosts: withSecret.profile.connection.hosts, replicaSet: 'rs0' },
      },
      secrets: { password: 'p@ss:w/rd' },
    });
  });

  it('counts Compass entries whose secrets are encrypted, and skips tunnels it cannot follow', () => {
    const file = {
      type: 'Compass Connections',
      version: { $numberInt: '1' },
      connections: [
        {
          id: 'a',
          connectionOptions: { connectionString: 'mongodb+srv://jallen@cluster0.example.net/' },
          favorite: { name: 'Dochub', color: 'color7' },
          connectionSecrets: 'AAGRWyDU',
        },
        {
          id: 'b',
          connectionOptions: {
            connectionString: 'mongodb://localhost:27017/',
            sshTunnel: { host: 'bastion' },
          },
          favorite: { name: 'Via SSH' },
        },
        { id: 'c', connectionOptions: { connectionString: 'http://nope' } },
      ],
    };
    const read = readConnectionFile(JSON.stringify(file));
    expect(read.entries.map((entry) => entry.draft.name)).toEqual(['Dochub']);
    expect(read.withoutSecrets).toBe(1);
    expect(read.skipped).toEqual([
      { entry: 'Via SSH', problem: 'unsupported' },
      { entry: '#3', problem: 'invalid' },
    ]);
  });

  it('reads connection strings one per line, named by their hosts, skipping comments', () => {
    const read = readConnectionFile(
      '﻿# team\nmongodb://a.example:27017,b.example/?replicaSet=rs\n\n// old\nnot a uri\nmongodb+srv://u:pw@c.example.net\n',
    );
    expect(read.format).toBe('uris');
    expect(read.entries.map((entry) => entry.draft.name)).toEqual([
      'a.example:27017,b.example',
      'c.example.net',
    ]);
    expect(read.entries[1]?.secrets).toEqual({ password: 'pw' });
    expect(read.skipped).toEqual([{ entry: 'line 5', problem: 'invalid' }]);
  });

  it('refuses other JSON, broken JSON, and entries the editor would refuse', () => {
    expect(readConnectionFile('{"type":"Other","connections":[]}')).toMatchObject({
      format: null,
      skipped: [{ entry: 'file', problem: 'unsupported' }],
    });
    expect(readConnectionFile('{"type":').skipped).toEqual([{ entry: 'file', problem: 'invalid' }]);
    const read = readConnectionFile(
      JSON.stringify({
        type: 'Kwerro Connections',
        version: 1,
        connections: [{ name: 'Bad', connection: { scheme: 'http' } }, 'x'],
      }),
    );
    expect(read.entries).toEqual([]);
    expect(read.skipped).toEqual([
      { entry: 'Bad', problem: 'invalid' },
      { entry: '#2', problem: 'invalid' },
    ]);
  });

  it('reads at most 1,000 connections', () => {
    const read = readConnectionFile('mongodb://h\n'.repeat(1002));
    expect(read.entries).toHaveLength(1000);
    expect(read.skipped).toEqual([{ entry: '2', problem: 'tooMany' }]);
  });
});

describe('freeConnectionName', () => {
  it('numbers a taken name', () => {
    expect(freeConnectionName('Local', new Set())).toBe('Local');
    expect(freeConnectionName('Local', new Set(['Local', 'Local (2)']))).toBe('Local (3)');
  });
});
