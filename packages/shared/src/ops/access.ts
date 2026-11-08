// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';
import { DatabaseNameSchema } from '../browse/namespaces';

/*
 * Users and roles, read with `usersInfo` and `rolesInfo`. Credentials are
 * never asked for, and any the server sends are removed in main; neither is
 * custom data, which is free-form and may hold anything.
 */

/** At most this many users or roles are listed. */
export const MAX_ACCESS_ENTRIES = 5_000;
/** Listing users across databases one by one stops after this many databases. */
export const MAX_ACCESS_DATABASES = 100;

const NameSchema = z.string().max(1_024);
export const RoleRefSchema = z.object({ role: NameSchema, db: NameSchema });
export type RoleRef = z.infer<typeof RoleRefSchema>;

export const PrivilegeSchema = z.object({
  resource: z.object({
    db: NameSchema.optional(),
    collection: NameSchema.optional(),
    cluster: z.boolean().optional(),
    anyResource: z.boolean().optional(),
  }),
  actions: z.array(z.string().max(200)).max(500),
});
export type Privilege = z.infer<typeof PrivilegeSchema>;

export const RestrictionSchema = z.object({
  clientSource: z.array(z.string().max(200)).max(100).optional(),
  serverAddress: z.array(z.string().max(200)).max(100).optional(),
});

export const UsersRequestSchema = z.strictObject({
  requestId: RequestIdSchema,
  connectionId: z.uuid(),
  /** One database's users, or (null) the whole deployment's. */
  database: DatabaseNameSchema.nullable(),
  /** One user of `database`, with inherited roles and privileges. */
  user: NameSchema.min(1).optional(),
});
export type UsersRequest = z.infer<typeof UsersRequestSchema>;

export const UserEntrySchema = z.object({
  user: NameSchema,
  db: NameSchema,
  roles: z.array(RoleRefSchema).max(1_000),
  mechanisms: z.array(z.string().max(100)).max(10),
  /** With `user` only: the server gives these, and privileges, for one user at a time. */
  authenticationRestrictions: z.array(RestrictionSchema).max(100).optional(),
  inheritedRoles: z.array(RoleRefSchema).max(5_000).optional(),
  inheritedPrivileges: z.array(PrivilegeSchema).max(5_000).optional(),
});
export type UserEntry = z.infer<typeof UserEntrySchema>;

export const UsersResponseSchema = z.object({
  users: z.array(UserEntrySchema).max(MAX_ACCESS_ENTRIES),
  /** Databases whose users this user may not read; listed one by one when the deployment's could not be. */
  unreadable: z.array(NameSchema).max(MAX_ACCESS_DATABASES),
  /** More databases than were read. */
  truncated: z.boolean(),
});
export type UsersResponse = z.infer<typeof UsersResponseSchema>;

export const RolesRequestSchema = z.strictObject({
  requestId: RequestIdSchema,
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  /** Built-in roles too. */
  builtin: z.boolean(),
});
export type RolesRequest = z.infer<typeof RolesRequestSchema>;

export const RoleEntrySchema = z.object({
  role: NameSchema,
  db: NameSchema,
  builtin: z.boolean(),
  roles: z.array(RoleRefSchema).max(1_000),
  inheritedRoles: z.array(RoleRefSchema).max(5_000),
  privileges: z.array(PrivilegeSchema).max(5_000),
  inheritedPrivileges: z.array(PrivilegeSchema).max(5_000),
  authenticationRestrictions: z.array(RestrictionSchema).max(100),
});
export type RoleEntry = z.infer<typeof RoleEntrySchema>;

export const RolesResponseSchema = z.object({
  roles: z.array(RoleEntrySchema).max(MAX_ACCESS_ENTRIES),
});
export type RolesResponse = z.infer<typeof RolesResponseSchema>;
