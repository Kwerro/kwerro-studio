// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { defaultConnectionForm, type StoredConnection } from '@burrowly/shared';
import { buildFolderTree, folderPaths } from './folders';

let counter = 0;
function connection(name: string, folder = ''): StoredConnection {
  counter += 1;
  return {
    profile: {
      id: `00000000-0000-4000-8000-${counter.toString().padStart(12, '0')}`,
      name,
      folder,
      color: 'none',
      readOnly: false,
      rememberHistory: true,
      editorMode: 'form',
      connection: defaultConnectionForm(),
      createdAt: '2026-10-30T00:00:00.000Z',
      updatedAt: '2026-10-30T00:00:00.000Z',
    },
    savedSecrets: {
      password: false,
      tlsCertificateKeyFilePassword: false,
      awsSessionToken: false,
      sshPassword: false,
      sshPassphrase: false,
    },
  };
}

describe('buildFolderTree', () => {
  it('nests folders and sorts folders and connections naturally', () => {
    const tree = buildFolderTree([
      connection('db10'),
      connection('Orders', 'Production/EU'),
      connection('db2'),
      connection('Analytics', 'Production'),
      connection('Billing', 'Production/EU'),
      connection('Scratch', 'dev'),
    ]);
    expect(tree.connections.map((c) => c.profile.name)).toEqual(['db2', 'db10']);
    expect(tree.folders.map((f) => f.path)).toEqual(['dev', 'Production']);
    const production = tree.folders[1];
    expect(production?.connections.map((c) => c.profile.name)).toEqual(['Analytics']);
    expect(production?.folders.map((f) => [f.name, f.path])).toEqual([['EU', 'Production/EU']]);
    expect(production?.folders[0]?.connections.map((c) => c.profile.name)).toEqual([
      'Billing',
      'Orders',
    ]);
  });

  it('lists every folder path, parents included', () => {
    expect(folderPaths([connection('a', 'Production/EU/West'), connection('b', 'dev')])).toEqual([
      'dev',
      'Production',
      'Production/EU',
      'Production/EU/West',
    ]);
  });
});
