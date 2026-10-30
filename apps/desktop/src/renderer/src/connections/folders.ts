// SPDX-License-Identifier: GPL-3.0-or-later

import type { StoredConnection } from '@burrowly/shared';

export interface FolderNode {
  /** The last path segment; empty for the root. */
  name: string;
  /** The full slash-separated path; empty for the root. */
  path: string;
  folders: FolderNode[];
  connections: StoredConnection[];
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Groups connections into their folders (`Production/EU` nests EU in Production), sorted by name. */
export function buildFolderTree(connections: StoredConnection[]): FolderNode {
  const root: FolderNode = { name: '', path: '', folders: [], connections: [] };
  const byPath = new Map<string, FolderNode>([['', root]]);

  const folderAt = (path: string): FolderNode => {
    const existing = byPath.get(path);
    if (existing) return existing;
    const slash = path.lastIndexOf('/');
    const parent = folderAt(slash === -1 ? '' : path.slice(0, slash));
    const node: FolderNode = { name: path.slice(slash + 1), path, folders: [], connections: [] };
    parent.folders.push(node);
    byPath.set(path, node);
    return node;
  };

  for (const connection of connections)
    folderAt(connection.profile.folder).connections.push(connection);

  const sort = (node: FolderNode): void => {
    node.folders.sort((a, b) => collator.compare(a.name, b.name));
    node.connections.sort((a, b) => collator.compare(a.profile.name, b.profile.name));
    node.folders.forEach(sort);
  };
  sort(root);
  return root;
}

/** Every folder path in use, parents included, for the editor's suggestions. */
export function folderPaths(connections: StoredConnection[]): string[] {
  const paths = new Set<string>();
  for (const { profile } of connections) {
    const parts = profile.folder.split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join('/'));
  }
  return [...paths].sort(collator.compare);
}
