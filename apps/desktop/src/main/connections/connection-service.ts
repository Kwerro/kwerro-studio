// SPDX-License-Identifier: GPL-3.0-or-later

import { access } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import {
  MongoClient,
  type MongoClientOptions,
  type TopologyDescriptionChangedEvent,
} from 'mongodb';
import { formToUri, mergeSecrets } from '@burrowly/core';
import type {
  ConnectRequest,
  ConnectionProfile,
  ConnectionSecrets,
  ConnectionState,
  ServerInfo,
  TestConnectionRequest,
  TestConnectionResult,
} from '@burrowly/shared';
import type { Logger } from '../logger';
import { UserFacingError } from '../ipc/user-facing-error';
import { ConnectionFailure, classifyConnectionError } from './connection-errors';
import type { ConnectionStore } from './connection-store';

const DEFAULT_TIMEOUT_MS = 15_000;

type ConnectionSettings = Pick<ConnectionProfile, 'connection' | 'ssh'>;

/** Mechanisms that cannot authenticate without a password. */
const PASSWORD_MECHANISMS = new Set(['DEFAULT', 'SCRAM-SHA-256', 'SCRAM-SHA-1', 'PLAIN']);

/** One connection attempt; lets `disconnect` and `cancelTest` stop it midway. */
interface Attempt {
  cancelled: boolean;
  client?: MongoClient;
}

interface OpenedClient {
  client: MongoClient;
  server: ServerInfo;
  latencyMs: number;
}

interface Session {
  state: ConnectionState;
  attempt: Attempt;
  opened?: OpenedClient;
  pending?: Promise<ConnectionState>;
}

export interface ConnectionServiceOptions {
  store: Pick<ConnectionStore, 'getWithSecrets'>;
  logger: Logger;
  /** Called with every state change; the main process forwards it to the renderer. */
  onStateChanged: (state: ConnectionState) => void;
  /** Server selection and connect timeout, unless the profile sets its own. */
  timeoutMs?: number;
  createClient?: (uri: string, options: MongoClientOptions) => MongoClient;
}

/**
 * Owns every live `MongoClient`. One client per open connection, created
 * here and nowhere else; the renderer only ever sees states and error codes.
 *
 * The driver reconnects on its own. This service watches its topology events
 * and reports `reconnecting` while no server is reachable, then `connected`
 * again once one is.
 */
export class ConnectionService {
  private readonly sessions = new Map<string, Session>();
  private readonly tests = new Map<string, Attempt>();

  constructor(private readonly options: ConnectionServiceOptions) {}

  states(): ConnectionState[] {
    return [...this.sessions.values()].map((session) => session.state);
  }

  /** The live client for a connected profile, for the browse and query services. */
  client(id: string): MongoClient | undefined {
    const session = this.sessions.get(id);
    return session?.state.status === 'connected' || session?.state.status === 'reconnecting'
      ? session.opened?.client
      : undefined;
  }

  async test({ testId, profile, secrets }: TestConnectionRequest): Promise<TestConnectionResult> {
    const saved = profile.id ? await this.options.store.getWithSecrets(profile.id) : undefined;
    const attempt: Attempt = { cancelled: false };
    this.tests.set(testId, attempt);
    try {
      const opened = await this.open(
        profile,
        mergeSecrets(saved?.secrets ?? {}, secrets, profile),
        attempt,
      );
      await opened.client.close();
      return { ok: true, server: opened.server, latencyMs: opened.latencyMs };
    } catch (error: unknown) {
      const failure = classifyConnectionError(error);
      this.options.logger.info('connections.test_failed', { code: failure.code });
      return { ok: false, error: failure };
    } finally {
      this.tests.delete(testId);
    }
  }

  cancelTest(testId: string): { cancelled: boolean } {
    const attempt = this.tests.get(testId);
    if (!attempt) return { cancelled: false };
    attempt.cancelled = true;
    void attempt.client?.close();
    return { cancelled: true };
  }

  connect({ id, secrets: oneTimeSecrets = {} }: ConnectRequest): Promise<ConnectionState> {
    const existing = this.sessions.get(id);
    if (existing?.pending) return existing.pending;
    if (existing && existing.state.status !== 'error') return Promise.resolve(existing.state);

    const session: Session = { state: { id, status: 'connecting' }, attempt: { cancelled: false } };
    this.sessions.set(id, session);
    this.emit(session.state);

    session.pending = (async (): Promise<ConnectionState> => {
      try {
        const stored = await this.options.store.getWithSecrets(id);
        if (!stored) throw new UserFacingError('NOT_FOUND', 'This connection no longer exists.');
        const secrets = mergeSecrets(stored.secrets, oneTimeSecrets, stored.profile);
        const opened = await this.open(stored.profile, secrets, session.attempt);
        if (this.sessions.get(id) !== session) {
          await opened.client.close();
          return { id, status: 'disconnected' };
        }
        session.opened = opened;
        this.watchTopology(session, opened.client);
        this.options.logger.info('connections.connected', { topology: opened.server.topology });
        return this.update(session, { id, status: 'connected', server: opened.server });
      } catch (error: unknown) {
        if (error instanceof UserFacingError) {
          this.sessions.delete(id);
          this.emit({ id, status: 'disconnected' });
          throw error;
        }
        const failure = classifyConnectionError(error);
        this.options.logger.warn('connections.connect_failed', { code: failure.code });
        if (this.sessions.get(id) !== session) return { id, status: 'disconnected' };
        return this.update(session, { id, status: 'error', error: failure });
      } finally {
        session.pending = undefined;
      }
    })();
    return session.pending;
  }

  async disconnect(id: string): Promise<ConnectionState> {
    const state: ConnectionState = { id, status: 'disconnected' };
    const session = this.sessions.get(id);
    if (!session) return state;
    this.sessions.delete(id);
    session.attempt.cancelled = true;
    await (session.opened?.client ?? session.attempt.client)?.close();
    this.emit(state);
    this.options.logger.info('connections.disconnected');
    return state;
  }

  /** Closes every connection and cancels every test, e.g. when the app quits. */
  async closeAll(): Promise<void> {
    for (const testId of this.tests.keys()) this.cancelTest(testId);
    await Promise.all([...this.sessions.keys()].map((id) => this.disconnect(id)));
  }

  private async open(
    settings: ConnectionSettings,
    secrets: ConnectionSecrets,
    attempt: Attempt,
  ): Promise<OpenedClient> {
    const { connection: form } = settings;
    await this.preflight(settings, secrets);
    if (settings.ssh) {
      // Arrives with the SSH tunnel slice.
      throw new ConnectionFailure('SSH_FAILED', 'SSH tunnels are not supported yet.');
    }

    const uri = formToUri(form, { secrets });
    const userOptions = new Set(form.options.map(({ key }) => key.toLowerCase()));
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const clientOptions: MongoClientOptions = {};
    if (!userOptions.has('serverselectiontimeoutms')) {
      clientOptions.serverSelectionTimeoutMS = timeoutMs;
    }
    if (!userOptions.has('connecttimeoutms')) clientOptions.connectTimeoutMS = timeoutMs;
    if (!userOptions.has('appname')) clientOptions.appName = 'Burrowly';

    const client = (this.options.createClient ?? ((u, o) => new MongoClient(u, o)))(
      uri,
      clientOptions,
    );
    attempt.client = client;
    try {
      if (attempt.cancelled) throw new ConnectionFailure('CANCELLED');
      await client.connect();
      if (attempt.cancelled) throw new ConnectionFailure('CANCELLED');
      const { server, latencyMs } = await this.describeServer(client);
      return { client, server, latencyMs };
    } catch (error: unknown) {
      await client.close().catch(() => undefined);
      throw attempt.cancelled ? new ConnectionFailure('CANCELLED') : error;
    }
  }

  /** Checks that need no network, so the user gets a precise error instead of a timeout. */
  private async preflight(settings: ConnectionSettings, secrets: ConnectionSecrets): Promise<void> {
    const { auth, tls } = settings.connection;
    if (PASSWORD_MECHANISMS.has(auth.mechanism) && auth.username && !secrets.password) {
      throw new ConnectionFailure('MISSING_SECRET', 'password');
    }
    if (tls.mode === 'off') return;
    const files: [string, string | undefined][] = [
      ['tlsCAFile', tls.caFile],
      ['tlsCertificateKeyFile', tls.certificateKeyFile],
    ];
    for (const [option, path] of files) {
      if (!path) continue;
      try {
        await access(path);
      } catch {
        throw new ConnectionFailure('TLS_FILE_NOT_FOUND', option);
      }
    }
  }

  private async describeServer(
    client: MongoClient,
  ): Promise<{ server: ServerInfo; latencyMs: number }> {
    const admin = client.db('admin');
    const started = performance.now();
    const hello = await admin.command({ hello: 1 });
    const latencyMs = Math.round(performance.now() - started);

    let version = 'unknown';
    try {
      const buildInfo = await admin.command({ buildInfo: 1 });
      if (typeof buildInfo['version'] === 'string') version = buildInfo['version'];
    } catch {
      // Some managed services restrict buildInfo; the version is informational.
    }
    const topology: ServerInfo['topology'] =
      hello['msg'] === 'isdbgrid'
        ? 'sharded'
        : typeof hello['setName'] === 'string'
          ? 'replicaSet'
          : client.options.loadBalanced
            ? 'loadBalanced'
            : 'standalone';
    return { server: { version, topology }, latencyMs };
  }

  private watchTopology(session: Session, client: MongoClient): void {
    client.on('topologyDescriptionChanged', (event: TopologyDescriptionChangedEvent) => {
      if (this.sessions.get(session.state.id) !== session) return;
      const { status } = session.state;
      if (status !== 'connected' && status !== 'reconnecting') return;
      const reachable = [...event.newDescription.servers.values()].some(
        (server) => server.type !== 'Unknown',
      );
      const next = reachable ? 'connected' : 'reconnecting';
      if (next === status) return;
      this.options.logger.info(reachable ? 'connections.reconnected' : 'connections.lost');
      this.update(session, { ...session.state, status: next });
    });
  }

  private update(session: Session, state: ConnectionState): ConnectionState {
    session.state = state;
    this.emit(state);
    return state;
  }

  private emit(state: ConnectionState): void {
    try {
      this.options.onStateChanged(state);
    } catch {
      this.options.logger.error('connections.state_listener_failed');
    }
  }
}
