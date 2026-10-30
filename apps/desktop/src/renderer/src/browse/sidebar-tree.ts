// SPDX-License-Identifier: GPL-3.0-or-later

import type {
  CollectionInfo,
  ConnectionStatus,
  DatabaseInfo,
  StoredConnection,
} from '@burrowly/shared';
import type { FolderNode } from '../connections/folders';
import { connectionKey, databaseKey } from './store';

/** A list the tree is waiting for, as far as the tree needs to know. */
export type ListState<T> =
  { status: 'pending' } | { status: 'error'; message: string } | { status: 'success'; items: T[] };

interface RowBase {
  key: string;
  /** Zero-based nesting level. */
  depth: number;
  parentKey: string | null;
  /** One-based position among siblings, and the sibling count, for screen readers. */
  position: number;
  setSize: number;
}

export type TreeRow = RowBase &
  (
    | { kind: 'folder'; folder: FolderNode; expanded: boolean }
    | {
        kind: 'connection';
        connection: StoredConnection;
        status: ConnectionStatus;
        expanded: boolean;
      }
    | { kind: 'database'; connectionId: string; database: DatabaseInfo; expanded: boolean }
    | { kind: 'collection'; connectionId: string; database: string; collection: CollectionInfo }
    | { kind: 'notice'; notice: 'connecting' | 'loading' | 'empty' | 'error'; message?: string }
  );

export interface TreeInput {
  root: FolderNode;
  collapsedFolders: Record<string, true>;
  /** Expanded connection and database keys. */
  expanded: Record<string, true>;
  statuses: Record<string, ConnectionStatus>;
  /** Database lists by connection id. */
  databases: Map<string, ListState<DatabaseInfo>>;
  /** Collection lists by `databaseKey`. */
  collections: Map<string, ListState<CollectionInfo>>;
}

/** Whether the connection has a live client to browse with. */
export function isOpen(status: ConnectionStatus): boolean {
  return status === 'connected' || status === 'reconnecting';
}

/** An expanded connection shows children while open, and a progress row while connecting. */
function showsChildren(status: ConnectionStatus): boolean {
  return isOpen(status) || status === 'connecting';
}

export function isExpandable(row: TreeRow): boolean {
  return row.kind === 'folder' || row.kind === 'connection' || row.kind === 'database';
}

/**
 * Flattens folders, connections, databases and collections into the rows the
 * sidebar shows, in order. Only expanded nodes contribute children, so the
 * result stays small however large the servers are; the list is virtualized.
 */
export function flattenTree(input: TreeInput): TreeRow[] {
  const rows: TreeRow[] = [];

  const notice = (
    parentKey: string,
    depth: number,
    kind: Extract<TreeRow, { kind: 'notice' }>['notice'],
    message?: string,
  ): void => {
    const row: TreeRow = {
      kind: 'notice',
      notice: kind,
      key: `${parentKey}/notice`,
      depth,
      parentKey,
      position: 1,
      setSize: 1,
    };
    if (message !== undefined) row.message = message;
    rows.push(row);
  };

  /** The items of a loaded, non-empty list; otherwise adds the row that explains why not. */
  const itemsOf = <T>(
    state: ListState<T> | undefined,
    parentKey: string,
    depth: number,
  ): T[] | undefined => {
    if (!state || state.status === 'pending') notice(parentKey, depth, 'loading');
    else if (state.status === 'error') notice(parentKey, depth, 'error', state.message);
    else if (state.items.length === 0) notice(parentKey, depth, 'empty');
    else return state.items;
    return undefined;
  };

  const addCollections = (connectionId: string, database: string, depth: number): void => {
    const parentKey = databaseKey(connectionId, database);
    const items = itemsOf(input.collections.get(parentKey), parentKey, depth);
    items?.forEach((collection, index) =>
      rows.push({
        kind: 'collection',
        key: `${parentKey}/${JSON.stringify(collection.name)}`,
        depth,
        parentKey,
        position: index + 1,
        setSize: items.length,
        connectionId,
        database,
        collection,
      }),
    );
  };

  const addDatabases = (connectionId: string, status: ConnectionStatus, depth: number): void => {
    const parentKey = connectionKey(connectionId);
    if (status === 'connecting') return notice(parentKey, depth, 'connecting');
    const items = itemsOf(input.databases.get(connectionId), parentKey, depth);
    items?.forEach((database, index) => {
      const key = databaseKey(connectionId, database.name);
      const expanded = Boolean(input.expanded[key]);
      rows.push({
        kind: 'database',
        key,
        depth,
        parentKey,
        position: index + 1,
        setSize: items.length,
        connectionId,
        database,
        expanded,
      });
      if (expanded) addCollections(connectionId, database.name, depth + 1);
    });
  };

  const addFolder = (node: FolderNode, depth: number, parentKey: string | null): void => {
    const setSize = node.folders.length + node.connections.length;
    let position = 0;
    for (const folder of node.folders) {
      const key = `folder:${folder.path}`;
      const expanded = !input.collapsedFolders[folder.path];
      position += 1;
      rows.push({ kind: 'folder', key, depth, parentKey, position, setSize, folder, expanded });
      if (expanded) addFolder(folder, depth + 1, key);
    }
    for (const connection of node.connections) {
      const { id } = connection.profile;
      const key = connectionKey(id);
      const status = input.statuses[id] ?? 'disconnected';
      const expanded = Boolean(input.expanded[key]) && showsChildren(status);
      position += 1;
      rows.push({
        kind: 'connection',
        key,
        depth,
        parentKey,
        position,
        setSize,
        connection,
        status,
        expanded,
      });
      if (expanded) addDatabases(id, status, depth + 1);
    }
  };

  addFolder(input.root, 0, null);
  return rows;
}
