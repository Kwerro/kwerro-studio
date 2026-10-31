// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  defaultConnectionForm,
  type CollectionInfo,
  type ConnectionStatus,
  type DatabaseInfo,
  type StoredConnection,
} from '@burrowly/shared';
import { buildFolderTree } from '../connections/folders';
import { flattenTree, type ListState, type TreeInput, type TreeRow } from './sidebar-tree';
import { connectionKey, databaseKey } from './store';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

function connection(id: string, name: string, folder = ''): StoredConnection {
  return {
    profile: {
      id,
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

function input(overrides: Partial<TreeInput> = {}): TreeInput {
  return {
    root: buildFolderTree([connection(A, 'Alpha', 'Prod'), connection(B, 'Beta')]),
    collapsedFolders: {},
    expanded: {},
    statuses: {},
    databases: new Map(),
    collections: new Map(),
    ...overrides,
  };
}

const ok = <T>(items: T[]): ListState<T> => ({ status: 'success', items });

/** A compact picture of the rows: indentation, then kind and label. */
function outline(rows: TreeRow[]): string[] {
  return rows.map((row) => {
    const label =
      row.kind === 'folder'
        ? row.folder.name
        : row.kind === 'connection'
          ? row.connection.profile.name
          : row.kind === 'database'
            ? row.database.name
            : row.kind === 'collection'
              ? `${row.collection.name} (${row.collection.type})`
              : (row.message ?? '');
    const kind = row.kind === 'notice' ? row.notice : row.kind;
    return '  '.repeat(row.depth) + `${kind} ${label}`.trim();
  });
}

describe('flattenTree', () => {
  it('shows folders and connections, collapsed by default', () => {
    expect(outline(flattenTree(input()))).toEqual([
      'folder Prod',
      '  connection Alpha',
      'connection Beta',
    ]);
  });

  it('hides the contents of collapsed folders', () => {
    const rows = flattenTree(input({ collapsedFolders: { Prod: true } }));
    expect(outline(rows)).toEqual(['folder Prod', 'connection Beta']);
  });

  it('shows no children for an expanded connection that is not open', () => {
    const statuses: Record<string, ConnectionStatus> = { [B]: 'error' };
    const rows = flattenTree(input({ expanded: { [connectionKey(B)]: true }, statuses }));
    expect(rows.at(-1)).toMatchObject({ kind: 'connection', expanded: false });
    expect(rows).toHaveLength(3);
  });

  it('shows progress while connecting and while loading', () => {
    const expanded: Record<string, true> = { [connectionKey(A)]: true, [connectionKey(B)]: true };
    const statuses: Record<string, ConnectionStatus> = { [A]: 'connecting', [B]: 'connected' };
    expect(outline(flattenTree(input({ expanded, statuses })))).toEqual([
      'folder Prod',
      '  connection Alpha',
      '    connecting',
      'connection Beta',
      '  loading',
    ]);
  });

  it('nests databases and collections of expanded nodes', () => {
    const databases = new Map<string, ListState<DatabaseInfo>>([
      [B, ok([{ name: 'shop', sizeOnDisk: 8192 }, { name: 'empty' }, { name: 'locked' }])],
    ]);
    const collections = new Map<string, ListState<CollectionInfo>>([
      [
        databaseKey(B, 'shop'),
        ok<CollectionInfo>([
          { name: 'orders', type: 'collection' },
          { name: 'big_orders', type: 'view' },
        ]),
      ],
      [databaseKey(B, 'empty'), ok<CollectionInfo>([])],
      [databaseKey(B, 'locked'), { status: 'error', message: 'Not allowed.' }],
    ]);
    const expanded: Record<string, true> = {
      [connectionKey(B)]: true,
      [databaseKey(B, 'shop')]: true,
      [databaseKey(B, 'empty')]: true,
      [databaseKey(B, 'locked')]: true,
    };
    const rows = flattenTree(
      input({ expanded, statuses: { [B]: 'reconnecting' }, databases, collections }),
    );
    expect(outline(rows)).toEqual([
      'folder Prod',
      '  connection Alpha',
      'connection Beta',
      '  database shop',
      '    collection orders (collection)',
      '    collection big_orders (view)',
      '  database empty',
      '    empty',
      '  database locked',
      '    error Not allowed.',
    ]);
  });

  it('gives every row a unique key, its parent and its place among siblings', () => {
    const databases = new Map([[B, ok([{ name: 'a' }, { name: 'b' }])]]);
    const rows = flattenTree(
      input({ expanded: { [connectionKey(B)]: true }, statuses: { [B]: 'connected' }, databases }),
    );
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    const [, , beta, first, second] = rows;
    expect(beta).toMatchObject({ kind: 'connection', position: 2, setSize: 2, parentKey: null });
    expect(first).toMatchObject({ position: 1, setSize: 2, parentKey: connectionKey(B) });
    expect(second).toMatchObject({ position: 2, setSize: 2, depth: 1 });
  });

  it('keeps names that look like key syntax apart', () => {
    const tricky = ['a", "b', 'a/b'];
    const keys = tricky.map((name) => databaseKey(A, name));
    expect(new Set(keys).size).toBe(2);
  });
});
