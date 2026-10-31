// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { mergeSecrets, savedSecretsOf } from '@burrowly/core';
import {
  ConnectionProfileSchema,
  type ConnectionProfile,
  type ConnectionSecrets,
  type ListConnectionsResponse,
  type SaveConnectionRequest,
  type StoredConnection,
} from '@burrowly/shared';
import type { Logger } from '../logger';
import { UserFacingError } from '../ipc/user-facing-error';
import { quarantineFile, readJsonFile, writeJsonFileAtomic } from './json-file';
import type { SecretStore } from './secret-store';

const ProfilesFileSchema = z.object({
  version: z.literal(1),
  profiles: z.array(z.unknown()),
});

export interface ConnectionStoreOptions {
  /** `connections.json`: profiles only, never secrets. */
  file: string;
  secrets: SecretStore;
  logger: Logger;
  now?: () => Date;
  newId?: () => string;
}

/**
 * Saved connections: profiles in a plain JSON file, secrets in the encrypted
 * `SecretStore`. All operations run one at a time, so concurrent saves from
 * the UI cannot interleave their read-modify-write cycles.
 */
export class ConnectionStore {
  private profiles: Map<string, ConnectionProfile> | undefined;
  /** Entries that failed validation, written back untouched so nothing is silently lost. */
  private invalidEntries: unknown[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly options: ConnectionStoreOptions) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
  }

  list(): Promise<ListConnectionsResponse> {
    return this.serialised(async () => {
      const profiles = [...(await this.load()).values()];
      const connections = await Promise.all(profiles.map((profile) => this.toStored(profile)));
      return { connections, secretStorage: this.options.secrets.status() };
    });
  }

  save({ profile: draft, secrets: updates }: SaveConnectionRequest): Promise<StoredConnection> {
    return this.serialised(async () => {
      const profiles = await this.load();
      const existing = draft.id === undefined ? undefined : profiles.get(draft.id);
      if (draft.id !== undefined && !existing) {
        throw new UserFacingError('NOT_FOUND', 'This connection no longer exists.');
      }
      const timestamp = this.now().toISOString();
      const profile = ConnectionProfileSchema.parse({
        ...draft,
        id: existing?.id ?? this.newId(),
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      });

      const current = existing ? await this.options.secrets.get(profile.id) : {};
      // Secrets first: if encryption is refused, the profile is left unchanged.
      await this.options.secrets.set(profile.id, mergeSecrets(current, updates, profile));
      profiles.set(profile.id, profile);
      await this.persist(profiles);
      this.options.logger.info('connections.saved', { created: !existing });
      return this.toStored(profile);
    });
  }

  delete(id: string): Promise<{ deleted: boolean }> {
    return this.serialised(async () => {
      const profiles = await this.load();
      if (!profiles.delete(id)) return { deleted: false };
      await this.persist(profiles);
      await this.options.secrets.delete(id);
      this.options.logger.info('connections.deleted');
      return { deleted: true };
    });
  }

  /**
   * Records the SSH host key seen on the first successful connect (trust on
   * first use). Does nothing if the profile already pins a key.
   */
  pinHostKey(id: string, fingerprint: string): Promise<void> {
    return this.serialised(async () => {
      const profiles = await this.load();
      const profile = profiles.get(id);
      if (!profile?.ssh || profile.ssh.hostKeyFingerprint) return;
      profiles.set(id, { ...profile, ssh: { ...profile.ssh, hostKeyFingerprint: fingerprint } });
      await this.persist(profiles);
      this.options.logger.info('connections.host_key_pinned');
    });
  }

  /** A saved profile, without its secrets. */
  profile(id: string): Promise<ConnectionProfile | undefined> {
    return this.serialised(async () => (await this.load()).get(id));
  }

  /** The profile and its decrypted secrets, for the main process only. Never send to the renderer. */
  getWithSecrets(
    id: string,
  ): Promise<{ profile: ConnectionProfile; secrets: ConnectionSecrets } | undefined> {
    return this.serialised(async () => {
      const profile = (await this.load()).get(id);
      if (!profile) return undefined;
      return { profile, secrets: await this.options.secrets.get(id) };
    });
  }

  private async toStored(profile: ConnectionProfile): Promise<StoredConnection> {
    return {
      profile,
      savedSecrets: savedSecretsOf(await this.options.secrets.savedKinds(profile.id)),
    };
  }

  private serialised<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<Map<string, ConnectionProfile>> {
    if (this.profiles) return this.profiles;
    const { file, logger } = this.options;
    this.profiles = new Map();

    let raw: unknown;
    try {
      raw = await readJsonFile(file);
    } catch {
      raw = null;
    }
    if (raw === undefined) return this.profiles;

    const parsed = ProfilesFileSchema.safeParse(raw);
    if (!parsed.success) {
      await quarantineFile(file, this.now());
      logger.error('connections.file_unreadable');
      return this.profiles;
    }
    // One bad entry (e.g. hand-edited) must not cost the user every other connection.
    for (const entry of parsed.data.profiles) {
      const profile = ConnectionProfileSchema.safeParse(entry);
      if (profile.success) this.profiles.set(profile.data.id, profile.data);
      else this.invalidEntries.push(entry);
    }
    if (this.invalidEntries.length > 0) {
      logger.warn('connections.invalid_entries_skipped', { count: this.invalidEntries.length });
    }
    return this.profiles;
  }

  private async persist(profiles: Map<string, ConnectionProfile>): Promise<void> {
    await writeJsonFileAtomic(this.options.file, {
      version: 1,
      profiles: [...profiles.values(), ...this.invalidEntries],
    });
  }
}
