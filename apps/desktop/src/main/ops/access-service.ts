// SPDX-License-Identifier: GPL-3.0-or-later

import type { Db, Document, MongoClient } from 'mongodb';
import {
  MAX_ACCESS_DATABASES,
  MAX_ACCESS_ENTRIES,
  type Privilege,
  type RoleEntry,
  type RoleRef,
  type RolesRequest,
  type RolesResponse,
  type UserEntry,
  type UsersRequest,
  type UsersResponse,
} from '@burrowly/shared';
import { toBrowseError } from '../browse/browse-errors';
import type { ReadOperations } from '../browse/read-operations';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';

/*
 * The users and roles viewer, read with `usersInfo` and `rolesInfo`.
 *
 * Nothing that can authenticate leaves main: `showCredentials` is never
 * sent, and each entry is rebuilt field by field into the IPC shape, so a
 * `credentials` field (or anything else) the server sends anyway cannot pass
 * through. Custom data is not asked for either (`showCustomData: false`): it
 * is free-form and may hold anything. Only counts are logged.
 */

const MAX_TIME_MS = 10_000;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function roleRefs(value: unknown): RoleRef[] {
  if (!Array.isArray(value)) return [];
  return (value as Document[]).map((entry) => ({
    role: text(entry['role']),
    db: text(entry['db']),
  }));
}

function strings(value: unknown, max: number): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string').slice(0, max)
    : [];
}

function privileges(value: unknown): Privilege[] {
  if (!Array.isArray(value)) return [];
  return (value as Document[]).map((entry) => {
    const resource = (entry['resource'] ?? {}) as Document;
    return {
      resource: {
        ...(typeof resource['db'] === 'string' && { db: resource['db'] }),
        ...(typeof resource['collection'] === 'string' && { collection: resource['collection'] }),
        ...(resource['cluster'] === true && { cluster: true }),
        ...(resource['anyResource'] === true && { anyResource: true }),
      },
      actions: strings(entry['actions'], 500),
    };
  });
}

function restrictions(value: unknown): NonNullable<UserEntry['authenticationRestrictions']> {
  if (!Array.isArray(value)) return [];
  // Users carry a list of lists (one per role), roles one list.
  return (value as unknown[]).flat().flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const restriction = entry as Document;
    const clientSource = strings(restriction['clientSource'], 100);
    const serverAddress = strings(restriction['serverAddress'], 100);
    return [
      {
        ...(clientSource.length > 0 && { clientSource }),
        ...(serverAddress.length > 0 && { serverAddress }),
      },
    ];
  });
}

/** One user as the viewer shows it; nothing else of the server's entry is kept. */
export function toUserEntry(entry: Document, detailed: boolean): UserEntry {
  const user: UserEntry = {
    user: text(entry['user']),
    db: text(entry['db']),
    roles: roleRefs(entry['roles']),
    mechanisms: strings(entry['mechanisms'], 10),
  };
  if (detailed) {
    user.authenticationRestrictions = restrictions(entry['authenticationRestrictions']);
    user.inheritedRoles = roleRefs(entry['inheritedRoles']);
    user.inheritedPrivileges = privileges(entry['inheritedPrivileges']);
  }
  return user;
}

export function toRoleEntry(entry: Document): RoleEntry {
  return {
    role: text(entry['role']),
    db: text(entry['db']),
    builtin: entry['isBuiltin'] === true,
    roles: roleRefs(entry['roles']),
    inheritedRoles: roleRefs(entry['inheritedRoles']),
    privileges: privileges(entry['privileges']),
    inheritedPrivileges: privileges(entry['inheritedPrivileges']),
    authenticationRestrictions: restrictions(entry['authenticationRestrictions']),
  };
}

async function usersOf(db: Db, signal: AbortSignal, detail?: string): Promise<Document[]> {
  // Each command written out, as the lint guard asks: nothing of it comes from the user's text.
  const reply = detail
    ? await db.command(
        {
          usersInfo: { user: detail, db: db.databaseName },
          showPrivileges: true,
          showAuthenticationRestrictions: true,
          showCustomData: false,
          maxTimeMS: MAX_TIME_MS,
        },
        { signal },
      )
    : // The server refuses restrictions and privileges when listing many users.
      await db.command({ usersInfo: 1, showCustomData: false, maxTimeMS: MAX_TIME_MS }, { signal });
  return Array.isArray(reply['users']) ? (reply['users'] as Document[]) : [];
}

const isUnauthorized = (error: unknown) => toBrowseError(error).code === 'UNAUTHORIZED';

export class AccessService {
  constructor(private readonly options: { operations: ReadOperations; logger: Logger }) {}

  /**
   * One database's users; or the deployment's, with `forAllDBs`, and when
   * that is refused, database by database, saying which could not be read.
   * With `user`, that one user with what it inherits.
   */
  users({ requestId, connectionId, database, user }: UsersRequest): Promise<UsersResponse> {
    return this.options.operations.run(
      'access_users',
      connectionId,
      async (client, signal) => {
        if (user !== undefined) {
          if (database === null) {
            throw new UserFacingError('INVALID_REQUEST', 'A user is looked up in its database.');
          }
          const [found] = await usersOf(client.db(database), signal, user);
          return {
            users: found ? [toUserEntry(found, true)] : [],
            unreadable: [],
            truncated: false,
          };
        }
        const listed =
          database === null
            ? await this.allUsers(client, signal)
            : {
                users: await usersOf(client.db(database), signal),
                unreadable: [],
                truncated: false,
              };
        const users = listed.users
          .slice(0, MAX_ACCESS_ENTRIES)
          .map((entry) => toUserEntry(entry, false));
        this.options.logger.debug('access.users', {
          count: users.length,
          unreadable: listed.unreadable.length,
        });
        return { ...listed, users };
      },
      requestId,
    );
  }

  private async allUsers(client: MongoClient, signal: AbortSignal) {
    const admin = client.db('admin');
    try {
      const reply = await admin.command(
        { usersInfo: { forAllDBs: true }, showCustomData: false, maxTimeMS: MAX_TIME_MS },
        { signal },
      );
      const users = Array.isArray(reply['users']) ? (reply['users'] as Document[]) : [];
      return { users, unreadable: [] as string[], truncated: false };
    } catch (error: unknown) {
      if (!isUnauthorized(error)) throw error;
    }
    // Without the right to list every user, read each database this user can.
    const listed = await admin.command(
      { listDatabases: 1, nameOnly: true, authorizedDatabases: true },
      { signal },
    );
    const names = (Array.isArray(listed['databases']) ? (listed['databases'] as Document[]) : [])
      .map((entry) => text(entry['name']))
      .filter(Boolean);
    const users: Document[] = [];
    const unreadable: string[] = [];
    for (const name of names.slice(0, MAX_ACCESS_DATABASES)) {
      try {
        users.push(...(await usersOf(client.db(name), signal)));
      } catch (error: unknown) {
        if (!isUnauthorized(error)) throw error;
        unreadable.push(name);
      }
    }
    return { users, unreadable, truncated: names.length > MAX_ACCESS_DATABASES };
  }

  /** A database's roles, with privileges and what each inherits; built-in roles if asked. */
  roles({ requestId, connectionId, database, builtin }: RolesRequest): Promise<RolesResponse> {
    return this.options.operations.run(
      'access_roles',
      connectionId,
      async (client, signal) => {
        const reply = await client.db(database).command(
          {
            rolesInfo: 1,
            showPrivileges: true,
            showBuiltinRoles: builtin,
            showAuthenticationRestrictions: true,
            maxTimeMS: MAX_TIME_MS,
          },
          { signal },
        );
        const roles = (Array.isArray(reply['roles']) ? (reply['roles'] as Document[]) : [])
          .slice(0, MAX_ACCESS_ENTRIES)
          .map(toRoleEntry);
        this.options.logger.debug('access.roles', { count: roles.length });
        return { roles };
      },
      requestId,
    );
  }
}
