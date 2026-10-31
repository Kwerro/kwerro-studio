// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import {
  ConnectionSecretsSchema,
  secretKinds,
  type ConnectionSecrets,
  type SecretKind,
  type SecretStorageStatus,
} from '@burrowly/shared';
import type { Logger } from '../logger';
import { UserFacingError } from '../ipc/user-facing-error';
import { quarantineFile, readJsonFile, writeJsonFileAtomic } from './json-file';

/** The parts of Electron's `safeStorage` we use; injectable for tests. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  /** Linux only in Electron. */
  getSelectedStorageBackend?(): string;
  /** Linux only in Electron; a no-op elsewhere. */
  setUsePlainTextEncryption?(usePlainText: boolean): void;
}

/**
 * On Linux without a keyring (`basic_text`), Electron 45 reports encryption
 * as unavailable unless the app opts into Chromium's fixed-key fallback. Opt
 * in, so secrets are still saved there with the "weak" warning (as designed in
 * Milestone 1) instead of never being saved. Call once, after `ready`, when
 * the backend is known. Does nothing when a real keyring is in use.
 */
export function allowWeakLinuxEncryption(
  safeStorage: SafeStorageLike,
  platform: NodeJS.Platform,
): boolean {
  if (platform !== 'linux' || safeStorage.getSelectedStorageBackend?.() !== 'basic_text') {
    return false;
  }
  safeStorage.setUsePlainTextEncryption?.(true);
  return true;
}

export function secretStorageStatus(
  safeStorage: SafeStorageLike,
  platform: NodeJS.Platform,
): SecretStorageStatus {
  if (!safeStorage.isEncryptionAvailable()) return 'unavailable';
  if (platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
    return 'weak';
  }
  return 'secure';
}

/**
 * `kinds` records which secrets an entry holds. It is not sensitive, and
 * keeping it in the clear means listing connections never decrypts anything
 * (which can prompt for keychain access on macOS).
 */
const SecretsFileSchema = z.object({
  version: z.literal(1),
  entries: z.record(
    z.string(),
    z.object({ kinds: z.array(z.enum(secretKinds)), data: z.base64() }),
  ),
});
type SecretsFile = z.infer<typeof SecretsFileSchema>;
type SecretEntry = SecretsFile['entries'][string];

export interface SecretStoreOptions {
  file: string;
  safeStorage: SafeStorageLike;
  platform: NodeJS.Platform;
  logger: Logger;
  now?: () => Date;
}

/**
 * Connection secrets, encrypted per connection with the OS keychain-backed
 * `safeStorage` and kept in their own file, apart from the profiles.
 * Not safe for concurrent writers: `ConnectionStore` serialises calls.
 */
export class SecretStore {
  private entries: Map<string, SecretEntry> | undefined;

  constructor(private readonly options: SecretStoreOptions) {}

  status(): SecretStorageStatus {
    return secretStorageStatus(this.options.safeStorage, this.options.platform);
  }

  async savedKinds(id: string): Promise<SecretKind[]> {
    return (await this.load()).get(id)?.kinds ?? [];
  }

  /** Decrypts a connection's secrets. Returns `{}` (and logs) if they cannot be read. */
  async get(id: string): Promise<ConnectionSecrets> {
    const entry = (await this.load()).get(id);
    if (!entry) return {};
    if (!this.options.safeStorage.isEncryptionAvailable()) {
      this.options.logger.warn('secrets.unavailable');
      return {};
    }
    try {
      const plain = this.options.safeStorage.decryptString(Buffer.from(entry.data, 'base64'));
      return ConnectionSecretsSchema.parse(JSON.parse(plain));
    } catch {
      // Typically the keychain entry changed (new machine, reset keyring).
      this.options.logger.warn('secrets.decrypt_failed');
      return {};
    }
  }

  /** Replaces a connection's secrets; an empty object removes the entry. */
  async set(id: string, secrets: ConnectionSecrets): Promise<void> {
    const entries = await this.load();
    const kinds = secretKinds.filter((kind) => secrets[kind] !== undefined);
    if (kinds.length === 0) {
      if (!entries.delete(id)) return;
    } else {
      if (this.status() === 'unavailable') {
        throw new UserFacingError(
          'SECRET_STORAGE_UNAVAILABLE',
          'Passwords cannot be saved because secure storage is not available on this system.',
        );
      }
      const data = this.options.safeStorage.encryptString(JSON.stringify(secrets));
      entries.set(id, { kinds, data: data.toString('base64') });
    }
    await this.persist(entries);
  }

  async delete(id: string): Promise<void> {
    const entries = await this.load();
    if (entries.delete(id)) await this.persist(entries);
  }

  private async load(): Promise<Map<string, SecretEntry>> {
    if (this.entries) return this.entries;
    const { file, logger, now = () => new Date() } = this.options;
    let raw: unknown;
    try {
      raw = await readJsonFile(file);
    } catch {
      raw = null;
    }
    const parsed = raw === undefined ? undefined : SecretsFileSchema.safeParse(raw);
    if (parsed && !parsed.success) {
      await quarantineFile(file, now());
      logger.error('secrets.file_unreadable');
    }
    this.entries = new Map(parsed?.success ? Object.entries(parsed.data.entries) : []);
    return this.entries;
  }

  private async persist(entries: Map<string, SecretEntry>): Promise<void> {
    const content: SecretsFile = { version: 1, entries: Object.fromEntries(entries) };
    await writeJsonFileAtomic(this.options.file, content);
  }
}
