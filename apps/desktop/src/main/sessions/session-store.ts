// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SESSION_FILE_MAX_BYTES,
  SESSIONS_MAX,
  SessionSchema,
  UNNAMED_SESSION_PREFIX,
  emptySessionSnapshot,
  nextUnnamedName,
  sameSessionName,
  sessionConnections,
  type Session,
  type SessionCreateResponse,
  type SessionListResponse,
  type SessionSnapshot,
  type SessionSummary,
} from '@kwerro/shared';
import { quarantineFile, readJsonFile, writeJsonFileAtomic } from '../connections/json-file';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';

export interface SessionStoreOptions {
  /** `sessions/` in the app's user data folder: one file per session, readable by the user only. */
  dir: string;
  logger: Logger;
  /** Whether the user keeps sessions (Settings); when not, nothing is written. */
  keeps: () => Promise<boolean>;
  /**
   * The saved connections' ids. Tabs of any other connection (one deleted
   * while a save was on its way) are never written.
   */
  connectionIds?: () => Promise<ReadonlySet<string>>;
  now?: () => Date;
  newId?: () => string;
}

/** Session files are named by id only: a name never reaches the file system. */
const FILE_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;

/** A session created but not written yet: it has no tabs and the name it was given. */
interface Pending {
  id: string;
  name: string;
  createdAt: string;
}

const isUnnamed = (name: string): boolean =>
  new RegExp(`^${UNNAMED_SESSION_PREFIX}[1-9][0-9]*$`, 'i').test(name);

const summaryOf = ({ id, name, updatedAt, openedAt, snapshot }: Session): SessionSummary => ({
  id,
  name,
  updatedAt,
  openedAt,
  tabCount: snapshot.tabs.length,
  connections: sessionConnections(snapshot),
});

/** A snapshot without one connection's tabs, keeping the shown tab when it stays. */
function withoutConnection(snapshot: SessionSnapshot, connectionId: string): SessionSnapshot {
  const shown = snapshot.activeTab === null ? undefined : snapshot.tabs[snapshot.activeTab];
  const tabs = snapshot.tabs.filter((tab) => tab.connectionId !== connectionId);
  if (tabs.length === 0) return emptySessionSnapshot;
  // Tabs name groups by index, so the groups stay as they are; one left empty is not opened.
  const groups = snapshot.groups ? { groups: snapshot.groups } : {};
  const kept = shown ? tabs.indexOf(shown) : -1;
  if (kept !== -1) return { tabs, activeTab: kept, ...groups };
  if (snapshot.activeTab === null) return { tabs, activeTab: null, ...groups };
  // Show the tab that took the removed one's place, as closing a tab does.
  const before = snapshot.tabs
    .slice(0, snapshot.activeTab)
    .filter((tab) => tab.connectionId !== connectionId).length;
  return { tabs, activeTab: Math.min(before, tabs.length - 1), ...groups };
}

/**
 * Named query sessions, one JSON file each in `sessions/`, written
 * atomically and readable by the user only. A session that cannot be read
 * is moved aside and counted, never deleted. A new session is written only
 * once it has a tab or a name of the user's choosing, and an unnamed one is
 * removed again when its last tab closes. Operations run one at a time.
 * Logs only counts: never a name, a tab or a text.
 */
export class SessionStore {
  private sessions: Map<string, Session> | undefined;
  private pending: Pending | undefined;
  private unreadable = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly options: SessionStoreOptions) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
  }

  list(): Promise<SessionListResponse> {
    return this.serialised(async () => {
      const sessions = [...(await this.load()).values()];
      sessions.sort((a, b) => b.openedAt.localeCompare(a.openedAt) || a.id.localeCompare(b.id));
      return {
        sessions: sessions.map(summaryOf),
        lastOpenedId: sessions[0]?.id ?? null,
        unreadable: this.unreadable,
      };
    });
  }

  create(): Promise<SessionCreateResponse> {
    return this.serialised(async () => {
      const sessions = await this.load();
      if (sessions.size >= SESSIONS_MAX) {
        throw new UserFacingError(
          'INVALID_REQUEST',
          `There are already ${SESSIONS_MAX} sessions. Delete one to start another.`,
        );
      }
      // Only one session waits to be written: the one open. Starting another leaves it.
      const name = nextUnnamedName([...sessions.values()].map((session) => session.name));
      this.pending = { id: this.newId(), name, createdAt: this.now().toISOString() };
      this.options.logger.info('sessions.created');
      return { id: this.pending.id, name };
    });
  }

  open(id: string): Promise<{ session: Session }> {
    return this.serialised(async () => {
      const session = (await this.load()).get(id);
      if (!session) throw notFound();
      const opened: Session = { ...session, openedAt: this.now().toISOString() };
      if (await this.options.keeps()) await this.write(opened);
      else this.sessions?.set(id, opened);
      return { session: opened };
    });
  }

  /** Keeps a session's tabs. Resolves when it was written, or null when nothing was. */
  save(id: string, given: SessionSnapshot): Promise<{ updatedAt: string | null }> {
    return this.serialised(async () => {
      const snapshot = await this.withKnownConnections(given);
      const sessions = await this.load();
      const session = sessions.get(id);
      const pending = this.pending?.id === id ? this.pending : undefined;
      if (!session && !pending) throw notFound();
      if (!(await this.options.keeps())) return { updatedAt: null };
      const empty = snapshot.tabs.length === 0;
      if (!session) {
        if (empty || !pending) return { updatedAt: null };
        const at = this.now().toISOString();
        await this.write({
          version: 1,
          id,
          name: pending.name,
          createdAt: pending.createdAt,
          updatedAt: at,
          openedAt: at,
          snapshot,
        });
        this.pending = undefined;
        this.options.logger.info('sessions.saved', { tabs: snapshot.tabs.length, created: true });
        return { updatedAt: at };
      }
      if (empty && isUnnamed(session.name)) {
        await this.remove(id);
        this.pending = { id, name: session.name, createdAt: session.createdAt };
        return { updatedAt: null };
      }
      const updatedAt = this.now().toISOString();
      await this.write({ ...session, snapshot, updatedAt });
      return { updatedAt };
    });
  }

  setName(id: string, name: string): Promise<{ name: string }> {
    return this.serialised(async () => {
      const sessions = await this.load();
      const session = sessions.get(id);
      const pending = this.pending?.id === id ? this.pending : undefined;
      if (!session && !pending) throw notFound();
      const trimmed = name.trim();
      const others = [...sessions.values(), ...(this.pending ? [this.pending] : [])];
      const clash = others.some((other) => other.id !== id && sameSessionName(other.name, trimmed));
      if (clash) {
        throw new UserFacingError('INVALID_REQUEST', 'Another session already has this name.');
      }
      const at = this.now().toISOString();
      if (session) {
        const renamed = { ...session, name: trimmed, updatedAt: at };
        if (await this.options.keeps()) await this.write(renamed);
        else sessions.set(id, renamed);
      } else if (pending) {
        // A name of the user's choosing is kept even before the session has a tab.
        if (await this.options.keeps()) {
          await this.write({
            version: 1,
            id,
            name: trimmed,
            createdAt: pending.createdAt,
            updatedAt: at,
            openedAt: at,
            snapshot: emptySessionSnapshot,
          });
          this.pending = undefined;
        } else {
          this.pending = { ...pending, name: trimmed };
        }
      }
      this.options.logger.info('sessions.renamed');
      return { name: trimmed };
    });
  }

  delete(id: string): Promise<{ deleted: boolean }> {
    return this.serialised(async () => {
      if (this.pending?.id === id) this.pending = undefined;
      if (!(await this.load()).has(id)) return { deleted: false };
      await this.remove(id);
      this.options.logger.info('sessions.deleted');
      return { deleted: true };
    });
  }

  /**
   * Removes a deleted connection's tabs from every session. An unnamed
   * session left without tabs is removed too. Resolves how many tabs and
   * sessions changed.
   */
  deleteConnection(connectionId: string): Promise<{ tabs: number; sessions: number }> {
    return this.serialised(async () => {
      let tabs = 0;
      let changed = 0;
      for (const session of [...(await this.load()).values()]) {
        const snapshot = withoutConnection(session.snapshot, connectionId);
        const removed = session.snapshot.tabs.length - snapshot.tabs.length;
        if (removed === 0) continue;
        tabs += removed;
        changed += 1;
        if (snapshot.tabs.length === 0 && isUnnamed(session.name)) await this.remove(session.id);
        else await this.write({ ...session, snapshot, updatedAt: this.now().toISOString() });
      }
      if (changed > 0)
        this.options.logger.info('sessions.connection_removed', { tabs, sessions: changed });
      return { tabs, sessions: changed };
    });
  }

  private async withKnownConnections(snapshot: SessionSnapshot): Promise<SessionSnapshot> {
    const known = await this.options.connectionIds?.();
    if (!known) return snapshot;
    let kept = snapshot;
    for (const tab of snapshot.tabs) {
      if (!known.has(tab.connectionId)) kept = withoutConnection(kept, tab.connectionId);
    }
    return kept;
  }

  private serialised<R>(task: () => Promise<R>): Promise<R> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private file(id: string): string {
    return join(this.options.dir, `${id}.json`);
  }

  private async write(session: Session): Promise<void> {
    const valid = SessionSchema.parse(session);
    const bytes = Buffer.byteLength(`${JSON.stringify(valid, null, 2)}\n`);
    if (bytes > SESSION_FILE_MAX_BYTES) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This session is too large to keep (over 4 MB). Close some tabs or shorten long scripts.',
      );
    }
    await mkdir(this.options.dir, { recursive: true, mode: 0o700 });
    await writeJsonFileAtomic(this.file(valid.id), valid);
    this.sessions?.set(valid.id, valid);
  }

  private async remove(id: string): Promise<void> {
    await rm(this.file(id), { force: true });
    this.sessions?.delete(id);
  }

  private async load(): Promise<Map<string, Session>> {
    if (this.sessions) return this.sessions;
    const sessions = new Map<string, Session>();
    let names: string[];
    try {
      names = await readdir(this.options.dir);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      names = [];
    }
    for (const name of names.sort()) {
      const id = FILE_NAME.exec(name)?.[1];
      if (!id) continue;
      const session = await this.read(id);
      if (session) sessions.set(id, session);
    }
    this.sessions = sessions;
    return sessions;
  }

  /** Reads one session file; one that cannot be read is moved aside and counted. */
  private async read(id: string): Promise<Session | undefined> {
    const file = this.file(id);
    try {
      if ((await stat(file)).size > SESSION_FILE_MAX_BYTES) throw new Error('too large');
      const parsed = SessionSchema.safeParse(await readJsonFile(file));
      if (parsed.success && parsed.data.id === id) return parsed.data;
    } catch {
      // Not JSON, too large or unreadable: kept aside below like a file that is not valid.
    }
    this.unreadable += 1;
    await quarantineFile(file, this.now()).catch(() => undefined);
    this.options.logger.warn('sessions.file_unreadable');
    return undefined;
  }
}

const notFound = (): UserFacingError =>
  new UserFacingError('NOT_FOUND', 'This session no longer exists.');
