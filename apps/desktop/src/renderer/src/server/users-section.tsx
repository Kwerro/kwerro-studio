// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Privilege, RoleEntry, RoleRef, UserEntry } from '@burrowly/shared';
import { Checkbox, Select, cn } from '@burrowly/ui';
import { cancellable } from '../browse/document-queries';
import { browseKey, databasesQuery } from '../browse/queries';
import { useBrowseUi, type ServerTab } from '../browse/store';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';

/*
 * The server tab's users and roles: the users of a database or of the whole
 * deployment, and a database's roles, built-in ones marked. Selecting a user
 * reads what it inherits; a role shows its privileges as resource and
 * actions. Credentials and custom data are never read.
 */

const ref = ({ role, db }: RoleRef) => `${role}@${db}`;

function resourceText(privilege: Privilege): string {
  const { resource } = privilege;
  if (resource.cluster) return t('access.resource.cluster');
  if (resource.anyResource) return t('access.resource.any');
  const db = resource.db === '' ? t('access.resource.anyDatabase') : (resource.db ?? '');
  const collection =
    resource.collection === '' ? t('access.resource.anyCollection') : resource.collection;
  return collection === undefined ? db : `${db}.${collection}`;
}

function PrivilegeTable({ title, privileges }: { title: string; privileges: Privilege[] }) {
  if (privileges.length === 0) return null;
  return (
    <table className="w-full text-left text-xs" aria-label={title}>
      <caption className="mb-1 text-left text-xs font-semibold text-muted uppercase">
        {title}
      </caption>
      <thead className="text-muted">
        <tr>
          <th className="py-1 pr-3 font-medium">{t('access.resource')}</th>
          <th className="py-1 font-medium">{t('access.actions')}</th>
        </tr>
      </thead>
      <tbody>
        {privileges.map((privilege, index) => (
          <tr key={index} className="border-t border-border align-top">
            <td className="py-1 pr-3 font-mono break-all">{resourceText(privilege)}</td>
            <td className="py-1 font-mono">{privilege.actions.join(', ')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Refs({ refs }: { refs: RoleRef[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {refs.map((role) => (
        <span key={ref(role)} className="rounded bg-hover px-1.5 py-0.5 font-mono text-xs">
          {ref(role)}
        </span>
      ))}
    </span>
  );
}

export function UsersSection({ tab }: { tab: ServerTab }) {
  const setSection = useBrowseUi((ui) => ui.setServerSection);
  const databases = useQuery(databasesQuery(tab.connectionId));
  const names = databases.data?.databases.map((entry) => entry.name) ?? [];
  const usersFrom = tab.database;
  const rolesFrom = tab.database ?? 'admin';
  return (
    <div className="flex flex-col gap-6 pt-3" data-testid="server-users">
      <label className="flex items-center gap-2 text-sm">
        {t('access.database')}
        <Select
          value={usersFrom ?? ''}
          onChange={(event) =>
            setSection(tab.id, 'users', event.target.value === '' ? null : event.target.value)
          }
          className="w-56"
        >
          <option value="">{t('access.allDatabases')}</option>
          {[...new Set([...(usersFrom ? [usersFrom] : []), ...names])].map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </Select>
      </label>
      <Users connectionId={tab.connectionId} database={usersFrom} />
      <Roles connectionId={tab.connectionId} database={rolesFrom} />
    </div>
  );
}

function Users({ connectionId, database }: { connectionId: string; database: string | null }) {
  const [selected, setSelected] = useState<string | null>(null);
  const users = useQuery({
    queryKey: [...browseKey(connectionId), 'server', 'users', database] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.access.users({ requestId, connectionId, database }),
      ),
    retry: false,
  });
  const list = users.data?.users ?? [];
  const chosen = list.find((user) => ref({ role: user.user, db: user.db }) === selected);
  return (
    <section aria-label={t('access.users')} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">
        {database === null ? t('access.usersAll') : t('access.usersOf', { database })}
      </h3>
      {users.error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(users.error)}
        </p>
      )}
      {users.data && list.length === 0 && (
        <p className="text-xs text-muted">{t('access.noUsers')}</p>
      )}
      {users.data && users.data.unreadable.length > 0 && (
        <p className="text-xs text-muted">
          {t('access.unreadable', { databases: users.data.unreadable.join(', ') })}
        </p>
      )}
      {list.length > 0 && (
        <table className="w-full text-left text-sm" aria-label={t('access.usersTable')}>
          <thead className="text-xs text-muted">
            <tr>
              <th className="py-1 pr-3 font-medium">{t('access.user')}</th>
              <th className="py-1 pr-3 font-medium">{t('access.roles')}</th>
              <th className="py-1 font-medium">{t('access.mechanisms')}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((user) => {
              const key = ref({ role: user.user, db: user.db });
              return (
                <tr
                  key={key}
                  className={cn('border-t border-border align-top', key === selected && 'bg-hover')}
                >
                  <td className="py-1 pr-3">
                    <button
                      type="button"
                      aria-pressed={key === selected}
                      onClick={() => setSelected(key === selected ? null : key)}
                      className="font-mono text-xs underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                    >
                      {key}
                    </button>
                  </td>
                  <td className="py-1 pr-3">
                    <Refs refs={user.roles} />
                  </td>
                  <td className="py-1 text-xs text-muted">{user.mechanisms.join(', ')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {chosen && <UserDetails connectionId={connectionId} user={chosen} />}
    </section>
  );
}

function UserDetails({ connectionId, user }: { connectionId: string; user: UserEntry }) {
  const details = useQuery({
    queryKey: [...browseKey(connectionId), 'server', 'user', user.db, user.user] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.access.users({
          requestId,
          connectionId,
          database: user.db,
          user: user.user,
        }),
      ),
    retry: false,
  });
  const [found] = details.data?.users ?? [];
  return (
    <section
      aria-label={t('access.userDetails', { user: ref({ role: user.user, db: user.db }) })}
      className="flex flex-col gap-2 rounded-md border border-border p-3"
      data-testid="user-details"
    >
      {details.error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(details.error)}
        </p>
      )}
      {found && (
        <>
          <div className="flex flex-col gap-1 text-xs">
            <span className="text-muted">{t('access.inheritedRoles')}</span>
            <Refs refs={found.inheritedRoles ?? []} />
          </div>
          {(found.authenticationRestrictions ?? []).map((restriction, index) => (
            <p key={index} className="text-xs">
              {[
                restriction.clientSource &&
                  t('access.fromClients', { sources: restriction.clientSource.join(', ') }),
                restriction.serverAddress &&
                  t('access.toAddresses', { addresses: restriction.serverAddress.join(', ') }),
              ]
                .filter(Boolean)
                .join(' ')}
            </p>
          ))}
          <PrivilegeTable
            title={t('access.inheritedPrivileges', {
              count: formatCount(found.inheritedPrivileges?.length ?? 0),
            })}
            privileges={found.inheritedPrivileges ?? []}
          />
        </>
      )}
    </section>
  );
}

function Roles({ connectionId, database }: { connectionId: string; database: string }) {
  const [builtin, setBuiltin] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const roles = useQuery({
    queryKey: [...browseKey(connectionId), 'server', 'roles', database, builtin] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.access.roles({ requestId, connectionId, database, builtin }),
      ),
    retry: false,
  });
  const list = roles.data?.roles ?? [];
  const chosen = list.find((role) => ref(role) === selected);
  return (
    <section aria-label={t('access.rolesSection')} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-4">
        <h3 className="text-sm font-semibold">{t('access.rolesOf', { database })}</h3>
        <Checkbox
          label={t('access.showBuiltin')}
          checked={builtin}
          onChange={(event) => setBuiltin(event.target.checked)}
        />
      </div>
      {roles.error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(roles.error)}
        </p>
      )}
      {roles.data && list.length === 0 && (
        <p className="text-xs text-muted">{t('access.noRoles')}</p>
      )}
      {list.length > 0 && (
        <table className="w-full text-left text-sm" aria-label={t('access.rolesTable')}>
          <thead className="text-xs text-muted">
            <tr>
              <th className="py-1 pr-3 font-medium">{t('access.role')}</th>
              <th className="py-1 pr-3 font-medium">{t('access.inherits')}</th>
              <th className="py-1 font-medium">{t('access.privileges')}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((role: RoleEntry) => {
              const key = ref(role);
              return (
                <tr
                  key={key}
                  className={cn('border-t border-border align-top', key === selected && 'bg-hover')}
                >
                  <td className="py-1 pr-3">
                    <button
                      type="button"
                      aria-pressed={key === selected}
                      onClick={() => setSelected(key === selected ? null : key)}
                      className="font-mono text-xs underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                    >
                      {key}
                    </button>
                    {role.builtin && (
                      <span className="ml-2 rounded bg-hover px-1.5 py-0.5 text-xs text-muted">
                        {t('access.builtin')}
                      </span>
                    )}
                  </td>
                  <td className="py-1 pr-3">
                    <Refs refs={role.roles} />
                  </td>
                  <td className="py-1 text-xs tabular-nums">
                    {formatCount(role.inheritedPrivileges.length)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {chosen && (
        <section
          aria-label={t('access.roleDetails', { role: ref(chosen) })}
          className="flex flex-col gap-3 rounded-md border border-border p-3"
          data-testid="role-details"
        >
          <div className="flex flex-col gap-1 text-xs">
            <span className="text-muted">{t('access.inheritedRoles')}</span>
            <Refs refs={chosen.inheritedRoles} />
          </div>
          <PrivilegeTable
            title={t('access.ownPrivileges', { count: formatCount(chosen.privileges.length) })}
            privileges={chosen.privileges}
          />
          <PrivilegeTable
            title={t('access.inheritedPrivileges', {
              count: formatCount(chosen.inheritedPrivileges.length),
            })}
            privileges={chosen.inheritedPrivileges}
          />
        </section>
      )}
    </section>
  );
}
