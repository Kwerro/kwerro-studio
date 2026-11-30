// SPDX-License-Identifier: GPL-3.0-or-later

import {
  CONNECTION_FILE_MAX_ENTRIES,
  ConnectionDraftSchema,
  ConnectionSecretsSchema,
  type ConnectionDraft,
  type ConnectionFileFormat,
  type ConnectionForm,
  type ConnectionImportProblem,
  type ConnectionProfile,
  type ConnectionSecrets,
} from '@kwerro/shared';
import { applicableSecretKinds } from './connection-secrets';
import { formToUri, uriToForm } from './connection-uri';

/**
 * Connection files: Kwerro's own JSON, MongoDB Compass's "Compass
 * Connections" JSON, and plain connection strings one per line. Reading
 * never trusts the file: every entry is checked as the editor would check
 * it, and what cannot be read is reported, not guessed.
 */

export const KWERRO_FILE_TYPE = 'Kwerro Connections';
/** What files exported before the project was renamed from Burrowly say they are. */
const LEGACY_FILE_TYPE = 'Burrowly Connections';
export const COMPASS_FILE_TYPE = 'Compass Connections';

/** A connection read from a file, ready to save under a new id. */
export interface ConnectionFileEntry {
  draft: Omit<ConnectionDraft, 'id'>;
  secrets: ConnectionSecrets;
}

export interface ConnectionFileRead {
  format: ConnectionFileFormat | null;
  entries: ConnectionFileEntry[];
  /** Entries left out, by name or line, and why. */
  skipped: { entry: string; problem: ConnectionImportProblem }[];
  /** Entries whose secrets were encrypted (a Compass passphrase) and are not imported. */
  withoutSecrets: number;
}

export interface ConnectionFileWritten {
  text: string;
  /** Connections whose SSH tunnel or AWS keys the format cannot hold. */
  lossy: number;
}

export interface ExportedConnection {
  profile: ConnectionProfile;
  secrets: ConnectionSecrets;
}

/** Only the secrets a profile uses: a stale one is never written out. */
function usedSecrets(profile: ConnectionProfile, secrets: ConnectionSecrets): ConnectionSecrets {
  const kinds = applicableSecretKinds(profile);
  return Object.fromEntries(
    Object.entries(secrets).filter(([kind, value]) => value && kinds.has(kind as never)),
  );
}

/** Settings a connection string cannot carry. */
function lossyInUri(profile: ConnectionProfile, includeSecrets: boolean): boolean {
  if (profile.ssh) return true;
  const { auth } = profile.connection;
  return includeSecrets && auth.mechanism === 'MONGODB-AWS' && auth.aws?.source === 'accessKeys';
}

function uriOf({ profile, secrets }: ExportedConnection, includeSecrets: boolean): string {
  const used = includeSecrets ? usedSecrets(profile, secrets) : {};
  return formToUri(profile.connection, {
    secrets: {
      ...(used.password && { password: used.password }),
      ...(used.tlsCertificateKeyFilePassword && {
        tlsCertificateKeyFilePassword: used.tlsCertificateKeyFilePassword,
      }),
    },
  });
}

/** Writes connections as a file of the format. Secrets only with `includeSecrets`. */
export function writeConnectionFile(
  connections: readonly ExportedConnection[],
  format: ConnectionFileFormat,
  { includeSecrets, now }: { includeSecrets: boolean; now: Date },
): ConnectionFileWritten {
  if (format === 'kwerro') {
    const entries = connections.map(({ profile, secrets }) => {
      const used = includeSecrets ? usedSecrets(profile, secrets) : {};
      return {
        name: profile.name,
        folder: profile.folder,
        color: profile.color,
        readOnly: profile.readOnly,
        rememberHistory: profile.rememberHistory,
        editorMode: profile.editorMode,
        connection: profile.connection,
        ...(profile.ssh && { ssh: profile.ssh }),
        ...(Object.keys(used).length > 0 && { secrets: used }),
      };
    });
    const file = {
      type: KWERRO_FILE_TYPE,
      version: 1,
      exportedAt: now.toISOString(),
      connections: entries,
    };
    return { text: `${JSON.stringify(file, null, 2)}\n`, lossy: 0 };
  }
  const lossy = connections.filter(({ profile }) => lossyInUri(profile, includeSecrets)).length;
  if (format === 'uris') {
    const lines = connections.map((connection) => uriOf(connection, includeSecrets));
    return { text: `${lines.join('\n')}\n`, lossy };
  }
  // Compass's own export: Extended JSON numbers and dates, a connection string per entry.
  const file = {
    type: COMPASS_FILE_TYPE,
    version: { $numberInt: '1' },
    connections: connections.map((connection) => ({
      id: connection.profile.id,
      connectionOptions: { connectionString: uriOf(connection, includeSecrets) },
      favorite: { name: connection.profile.name },
      lastUsed: { $date: { $numberLong: String(Date.parse(connection.profile.updatedAt)) } },
    })),
  };
  return { text: `${JSON.stringify(file, null, 2)}\n`, lossy };
}

/** A name for a connection known only by its connection string: its hosts. */
export function hostsName(form: ConnectionForm): string {
  return form.hosts
    .map(({ host, port }) => (port === undefined ? host : `${host}:${port}`))
    .join(',')
    .slice(0, 200);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const entryLabel = (value: unknown, index: number): string => {
  const name = isObject(value) ? value['name'] : undefined;
  return typeof name === 'string' && name.trim() !== '' ? name.slice(0, 200) : `#${index + 1}`;
};

/** A connection string as a draft; throws when it is not one. */
function fromUri(uri: string, name: string | undefined): ConnectionFileEntry {
  const { form, secrets } = uriToForm(uri);
  const draft = ConnectionDraftSchema.omit({ id: true }).parse({
    name: name?.trim() ? name.trim().slice(0, 200) : hostsName(form),
    folder: '',
    color: 'none',
    readOnly: false,
    editorMode: 'uri',
    connection: form,
  });
  return { draft, secrets };
}

function readKwerro(connections: unknown[], read: ConnectionFileRead): void {
  connections.forEach((value, index) => {
    const label = entryLabel(value, index);
    if (!isObject(value)) {
      read.skipped.push({ entry: label, problem: 'invalid' });
      return;
    }
    const { secrets: secretsValue, ...rest } = value;
    const draft = ConnectionDraftSchema.omit({ id: true }).safeParse(rest);
    const secrets = ConnectionSecretsSchema.safeParse(secretsValue ?? {});
    if (!draft.success || !secrets.success) {
      read.skipped.push({ entry: label, problem: 'invalid' });
      return;
    }
    read.entries.push({ draft: draft.data, secrets: secrets.data });
  });
}

function readCompass(connections: unknown[], read: ConnectionFileRead): void {
  connections.forEach((value, index) => {
    const favorite = isObject(value) && isObject(value['favorite']) ? value['favorite'] : {};
    const label = entryLabel(favorite, index);
    const options =
      isObject(value) && isObject(value['connectionOptions']) ? value['connectionOptions'] : {};
    const uri = options['connectionString'];
    if (typeof uri !== 'string') {
      read.skipped.push({ entry: label, problem: 'invalid' });
      return;
    }
    // An SSH tunnel or proxy in Compass's own options: connecting without it could reach another server.
    if ('sshTunnel' in options || 'proxy' in options) {
      read.skipped.push({ entry: label, problem: 'unsupported' });
      return;
    }
    try {
      const name = typeof favorite['name'] === 'string' ? favorite['name'] : undefined;
      read.entries.push(fromUri(uri, name));
      if (isObject(value) && typeof value['connectionSecrets'] === 'string') {
        read.withoutSecrets += 1;
      }
    } catch {
      read.skipped.push({ entry: label, problem: 'invalid' });
    }
  });
}

function readUris(text: string, read: ConnectionFileRead): void {
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith('//')) return;
    try {
      read.entries.push(fromUri(line, undefined));
    } catch {
      read.skipped.push({ entry: `line ${index + 1}`, problem: 'invalid' });
    }
  });
}

/** Reads a connection file of any of the formats, telling them apart by their content. */
export function readConnectionFile(text: string): ConnectionFileRead {
  const read: ConnectionFileRead = { format: null, entries: [], skipped: [], withoutSecrets: 0 };
  const body = text.replace(/^\uFEFF/, '').trim();
  if (body.startsWith('{') || body.startsWith('[')) {
    let file: unknown;
    try {
      file = JSON.parse(body);
    } catch {
      read.skipped.push({ entry: 'file', problem: 'invalid' });
      return read;
    }
    const type = isObject(file) ? file['type'] : undefined;
    const connections = isObject(file) ? file['connections'] : undefined;
    if (
      !Array.isArray(connections) ||
      (type !== KWERRO_FILE_TYPE && type !== LEGACY_FILE_TYPE && type !== COMPASS_FILE_TYPE)
    ) {
      read.skipped.push({ entry: 'file', problem: 'unsupported' });
      return read;
    }
    read.format = type === COMPASS_FILE_TYPE ? 'compass' : 'kwerro';
    const kept = connections.slice(0, CONNECTION_FILE_MAX_ENTRIES);
    if (read.format === 'kwerro') readKwerro(kept, read);
    else readCompass(kept, read);
    if (connections.length > kept.length) {
      read.skipped.push({ entry: `${connections.length - kept.length}`, problem: 'tooMany' });
    }
    return read;
  }
  read.format = 'uris';
  readUris(body, read);
  if (read.entries.length > CONNECTION_FILE_MAX_ENTRIES) {
    const extra = read.entries.length - CONNECTION_FILE_MAX_ENTRIES;
    read.entries = read.entries.slice(0, CONNECTION_FILE_MAX_ENTRIES);
    read.skipped.push({ entry: `${extra}`, problem: 'tooMany' });
  }
  return read;
}

/** A name not taken yet: "Local", then "Local (2)", "Local (3)"… */
export function freeConnectionName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  for (let number = 2; ; number += 1) {
    const candidate = `${name.slice(0, 190)} (${number})`;
    if (!taken.has(candidate)) return candidate;
  }
}
