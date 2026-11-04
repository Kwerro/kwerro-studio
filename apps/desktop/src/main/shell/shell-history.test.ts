// SPDX-License-Identifier: GPL-3.0-or-later

import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SHELL_HISTORY_ENTRY_MAX_LENGTH,
  SHELL_HISTORY_PER_DATABASE,
  type ShellRef,
} from '@burrowly/shared';
import { makeLogger, useTempDir } from '../connections/test-helpers';
import { ShellHistory } from './shell-history';

const tempDir = useTempDir();

const connectionA = '11111111-1111-4111-8111-111111111111';
const connectionB = '22222222-2222-4222-8222-222222222222';
const app: ShellRef = { connectionId: connectionA, database: 'app' };
const admin: ShellRef = { ...app, database: 'admin' };
const elsewhere: ShellRef = { ...app, connectionId: connectionB };

async function makeHistory(options: { remembers?: (id: string) => boolean; max?: number } = {}) {
  const dir = await tempDir();
  const file = join(dir, 'shell-history.json');
  const logger = makeLogger();
  let id = 0;
  let tick = 0;
  const open = () =>
    new ShellHistory({
      file,
      logger,
      remembersHistory: (connectionId) =>
        Promise.resolve(options.remembers?.(connectionId) ?? true),
      now: () => new Date(Date.UTC(2026, 10, 3, 12, 0, 0, tick++)),
      newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`,
      ...(options.max !== undefined && { maxFileLength: options.max }),
    });
  return { dir, file, logger, history: open(), open };
}

const codes = async (history: ShellHistory, ref: ShellRef) =>
  (await history.list(ref)).entries.map((entry) => entry.code);

describe('ShellHistory', () => {
  it('keeps inputs newest first, per connection and database, across restarts', async () => {
    const { history, open } = await makeHistory();
    await history.record(app, 'let a = 1');
    await history.record(admin, 'db.version()');
    await history.record(app, 'a + 1');
    await history.record(elsewhere, 'print(2)');
    expect(await codes(history, app)).toEqual(['a + 1', 'let a = 1']);
    expect(await codes(open(), app)).toEqual(['a + 1', 'let a = 1']);
    expect(await codes(open(), admin)).toEqual(['db.version()']);
  });

  it('moves an input run again to the top instead of keeping it twice', async () => {
    const { history } = await makeHistory();
    await history.record(app, 'one');
    await history.record(app, 'two');
    await history.record(app, '  one\n');
    expect(await codes(history, app)).toEqual(['one', 'two']);
  });

  it('keeps the newest inputs of each database only', async () => {
    const { history } = await makeHistory();
    for (let index = 0; index <= SHELL_HISTORY_PER_DATABASE; index += 1) {
      await history.record(app, `print(${index})`);
    }
    await history.record(admin, 'kept');
    const kept = await codes(history, app);
    expect(kept).toHaveLength(SHELL_HISTORY_PER_DATABASE);
    expect(kept[0]).toBe(`print(${SHELL_HISTORY_PER_DATABASE})`);
    expect(kept).not.toContain('print(0)');
    expect(await codes(history, admin)).toEqual(['kept']);
  });

  it('keeps nothing for a connection that does not remember history, or a long input', async () => {
    const { history } = await makeHistory({ remembers: (id) => id === connectionA });
    await history.record(elsewhere, 'forgotten');
    await history.record(app, 'x'.repeat(SHELL_HISTORY_ENTRY_MAX_LENGTH + 1));
    await history.record(app, '   ');
    expect(await codes(history, elsewhere)).toEqual([]);
    expect(await codes(history, app)).toEqual([]);
  });

  it('deletes one entry, or the database’s whole history', async () => {
    const { history } = await makeHistory();
    await history.record(app, 'one');
    await history.record(app, 'two');
    await history.record(admin, 'other');
    const [newest] = (await history.list(app)).entries;
    expect(await history.delete({ ...app, id: newest?.id ?? '' })).toEqual({ deleted: 1 });
    expect(await codes(history, app)).toEqual(['one']);
    expect(await history.delete(app)).toEqual({ deleted: 1 });
    expect(await codes(history, app)).toEqual([]);
    expect(await codes(history, admin)).toEqual(['other']);
  });

  it('forgets a connection', async () => {
    const { history, open } = await makeHistory();
    await history.record(app, 'one');
    await history.record(elsewhere, 'two');
    await history.forgetConnection(connectionA);
    expect(await codes(open(), app)).toEqual([]);
    expect(await codes(open(), elsewhere)).toEqual(['two']);
  });

  it('drops the oldest inputs to stay under the file size', async () => {
    const { history, file } = await makeHistory({ max: 2_000 });
    for (let index = 0; index < 40; index += 1) await history.record(app, `print(${index})`);
    const kept = await codes(history, app);
    expect(kept.length).toBeLessThan(40);
    expect(kept[0]).toBe('print(39)');
    expect(JSON.stringify(JSON.parse(await readFile(file, 'utf8'))).length).toBeLessThanOrEqual(
      2_000,
    );
  });

  it('writes the file for the user only, and never logs an input', async () => {
    const { history, file, logger } = await makeHistory();
    await history.record(app, 'secretInput()');
    await history.delete(app);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o077).toBe(0);
    const logged = Object.values(logger).flatMap(
      (log: { mock: { calls: unknown[] } }) => log.mock.calls,
    );
    expect(JSON.stringify(logged)).not.toContain('secretInput');
  });

  it('keeps entries it cannot read, and sets aside a file it cannot read at all', async () => {
    const { dir, file, open } = await makeHistory();
    const good = {
      ...app,
      id: '00000000-0000-4000-8000-000000000099',
      ranAt: '2026-11-03T12:00:00.000Z',
      code: 'good',
    };
    await writeFile(file, JSON.stringify({ version: 1, history: [good, { broken: true }] }));
    const history = open();
    expect(await codes(history, app)).toEqual(['good']);
    await history.record(app, 'new');
    const written = JSON.parse(await readFile(file, 'utf8')) as { history: unknown[] };
    expect(written.history).toContainEqual({ broken: true });

    await writeFile(file, 'not json');
    expect(await codes(open(), app)).toEqual([]);
    expect((await readdir(dir)).some((name) => name !== 'shell-history.json')).toBe(true);
  });

  it('never keeps an input that may hold a password, and keeps one that asks for it', async () => {
    const { file, history } = await makeHistory();
    await history.record(app, 'db.createUser({ user: "ann", pwd: "hunter2", roles: [] })');
    await history.record(app, 'db.changeUserPassword("ann", "hunter2")');
    await history.record(app, 'db.createUser({ user: "ann", pwd: passwordPrompt(), roles: [] })');
    expect(await codes(history, app)).toEqual([
      'db.createUser({ user: "ann", pwd: passwordPrompt(), roles: [] })',
    ]);
    expect(await readFile(file, 'utf8')).not.toContain('hunter2');
  });

  it('takes an input back out, only for that connection and database', async () => {
    const { history, open } = await makeHistory();
    await history.record(app, 'db["p" + "wd"]');
    await history.record(admin, 'db["p" + "wd"]');
    await history.record(app, 'one');
    await history.forget(app, '  db["p" + "wd"]\n');
    await history.forget(app, 'never kept');
    expect(await codes(history, app)).toEqual(['one']);
    expect(await codes(open(), admin)).toEqual(['db["p" + "wd"]']);
    expect(await codes(open(), app)).toEqual(['one']);
  });

  it('removes inputs with passwords already in the file, valid entries or not', async () => {
    const { file, logger, open } = await makeHistory();
    const entry = (id: number, code: unknown) => ({
      ...app,
      id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      ranAt: '2026-11-03T12:00:00.000Z',
      code,
    });
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        history: [
          entry(1, 'db.createUser({ user: "ann", pwd: "hunter2", roles: [] })'),
          entry(2, 'db.t.find()'),
          { ...entry(3, 'db.changeUserPassword("ann", "hunter2")'), ranAt: 'not a date' },
        ],
      }),
    );
    expect(await codes(open(), app)).toEqual(['db.t.find()']);
    expect(await readFile(file, 'utf8')).not.toContain('hunter2');
    expect(logger.info).toHaveBeenCalledWith('shell.history_passwords_removed', { count: 2 });
  });
});
