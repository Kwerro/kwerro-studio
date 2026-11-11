// SPDX-License-Identifier: GPL-3.0-or-later

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BurrowlyApi } from '@burrowly/shared';
import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import {
  auditAccessibility,
  editorText,
  focusStopsWithoutRing,
  openByKeyboard,
  press,
  queryEditor,
  typeQuery,
} from './helpers';

/*
 * Named sessions across restarts. This file starts its own app (and starts it
 * again), with its own user data folder and server, so the restarts never
 * touch the main suite's state.
 */
test.describe.configure({ mode: 'serial' });

let app: ElectronApplication | undefined;
let mongod: MongoMemoryServer;
const userDataDir = mkdtempSync(join(tmpdir(), 'burrowly-e2e-sessions-'));
const sessionsDir = join(userDataDir, 'sessions');
const FILTER = '{ n: 2 }';

async function launch(): Promise<Page> {
  await app?.close();
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...env, BURROWLY_USER_DATA_DIR: userDataDir },
  });
  const page = await app.firstWindow();
  // Not the heading: behind the picker (a modal dialog) the page leaves the accessibility tree.
  await page.waitForLoadState('domcontentloaded');
  return page;
}

const setStartUp = (page: Page, startup: 'picker' | 'last') =>
  page.evaluate(
    (value) =>
      (window as unknown as { burrowly: BurrowlyApi }).burrowly.settings.set({
        sessions: { startup: value },
      }),
    startup,
  );

const connectedIds = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const states = await (
      window as unknown as { burrowly: BurrowlyApi }
    ).burrowly.connections.states();
    return states.filter((state) => state.status === 'connected').map((state) => state.id);
  });

/** What the session files hold, as text. */
function sessionFiles(): string[] {
  try {
    return readdirSync(sessionsDir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => readFileSync(join(sessionsDir, name), 'utf8'));
  } catch {
    return [];
  }
}

async function runFromPalette(page: Page, title: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Shift+P');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const input = palette.getByRole('combobox', { name: 'Type a command' });
  await expect(input).toBeFocused();
  await input.fill(title);
  await expect(palette.getByRole('option').first()).toContainText(title);
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
}

test.beforeAll(async () => {
  mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  const seed = new MongoClient(mongod.getUri());
  await seed
    .db('sess')
    .collection('alpha')
    .insertMany([{ n: 1 }, { n: 2 }]);
  await seed.db('sess').collection('beta').insertOne({ n: 3 });
  // A user, so a connection can need a password the app has not saved.
  await seed.db('admin').command({ createUser: 'sess-user', pwd: 'sess-pass', roles: ['root'] });
  await seed.close();
});

test.afterAll(async () => {
  await app?.close();
  await mongod?.stop();
  rmSync(userDataDir, { recursive: true, force: true });
});

test('starts a new session on the first run, and keeps the tabs as they change', async () => {
  const page = await launch();
  // Nothing kept yet: no picker, the welcome page, and a session waiting for its first tab.
  await expect(page.getByRole('dialog', { name: 'Sessions' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Welcome to Burrowly' })).toBeVisible();
  await expect(page.getByTestId('session-name')).toHaveText('Unnamed-1');
  expect(sessionFiles()).toEqual([]);

  const port = Number(new URL(mongod.getUri()).port);
  await page.evaluate(
    (port) =>
      (window as unknown as { burrowly: BurrowlyApi }).burrowly.connections.save({
        profile: {
          name: 'Sessions E2E',
          folder: '',
          color: 'none',
          readOnly: false,
          editorMode: 'form',
          connection: {
            scheme: 'mongodb',
            hosts: [{ host: '127.0.0.1', port }],
            auth: { mechanism: 'none' },
            tls: { mode: 'default', allowInvalidCertificates: false, allowInvalidHostnames: false },
            options: [],
          },
        },
        secrets: {},
      }),
    port,
  );
  // The sidebar lists saved connections when the window loads; a reload starts a new session.
  await page.reload();
  await expect(page.getByTestId('session-name')).toHaveText('Unnamed-1');
  const panel = await openByKeyboard(page, /Sessions E2E/, 'sess', 'alpha');
  await typeQuery(await queryEditor(panel, 'Filter'), FILTER);

  // Saved about a second after typing stops, in a file only the user can read.
  await expect.poll(() => sessionFiles().join('')).toContain(FILTER);
  const [name] = readdirSync(sessionsDir).filter((file) => file.endsWith('.json'));
  if (process.platform !== 'win32') {
    expect(statSync(join(sessionsDir, name!)).mode & 0o777).toBe(0o600);
  }
  const kept = sessionFiles().join('');
  expect(kept).not.toContain(mongod.getUri().replace(/\/$/, ''));
  // No results, runs or values read from the server (documents would carry their _id).
  expect(kept).not.toMatch(/"results"|"runId"|\$oid|\$numberInt/);
});

test('shows the sessions at start-up and connects only what the user ticks', async () => {
  const page = await launch();
  const picker = page.getByRole('dialog', { name: 'Sessions' });
  await expect(picker).toBeVisible();
  // Nothing connected by itself.
  expect(await connectedIds(page)).toEqual([]);
  const list = picker.getByRole('listbox', { name: 'Sessions' });
  await expect(list).toBeFocused();
  await expect(list.getByRole('option', { name: /Unnamed-1/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(await auditAccessibility(page)).toEqual([]);

  const tick = picker.getByRole('checkbox', { name: 'Sessions E2E' });
  await expect(tick).toBeChecked();
  await press(tick, 'Space');
  await expect(tick).not.toBeChecked();
  await list.focus();
  await page.keyboard.press('Enter');
  await expect(picker).toBeHidden();

  // The tab is back, waiting for its connection, which stayed unconnected.
  await expect(page.getByRole('tab', { name: /alpha/ })).toBeVisible();
  expect(await connectedIds(page)).toEqual([]);
  const panel = page.getByRole('tabpanel');
  await press(panel.getByRole('button', { name: 'Connect', exact: true }));
  await expect.poll(async () => (await connectedIds(page)).length).toBe(1);
  // What was typed is back, and nothing ran: no results tab was kept.
  await expect.poll(async () => editorText(await queryEditor(panel, 'Filter'))).toBe(FILTER);
  await expect(page.getByTestId('session-name')).toHaveText('Unnamed-1');
});

test('renames, starts, opens and deletes sessions by the keyboard', async () => {
  const page = await app!.firstWindow();
  await runFromPalette(page, 'Rename session');
  const rename = page.getByRole('dialog', { name: 'Rename session' });
  const name = rename.getByRole('textbox', { name: 'Name' });
  await expect(name).toBeFocused();
  await page.keyboard.type('Reports');
  await page.keyboard.press('Enter');
  await expect(rename).toBeHidden();
  await expect(page.getByTestId('session-name')).toHaveText('Reports');
  await expect.poll(() => sessionFiles().join('')).toContain('"name": "Reports"');

  // A new session: no tabs, the lowest free number, nothing written until it has a tab.
  await runFromPalette(page, 'New session');
  await expect(page.getByTestId('session-name')).toHaveText('Unnamed-1');
  await expect(page.getByRole('tab')).toHaveCount(0);
  expect(sessionFiles()).toHaveLength(1);

  await runFromPalette(page, 'Open session');
  const picker = page.getByRole('dialog', { name: 'Sessions' });
  const list = picker.getByRole('listbox', { name: 'Sessions' });
  await expect(list).toBeFocused();
  await expect(list.getByRole('option')).toHaveCount(1);
  await expect(list.getByRole('option', { name: /Reports/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('Delete');
  const confirm = page.getByRole('alertdialog', { name: 'Delete session “Reports”?' });
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await press(confirm.getByRole('button', { name: 'Delete' }));
  await expect(picker.getByText('No sessions yet.')).toBeVisible();
  expect(sessionFiles()).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(page.getByTestId('session-name')).toHaveText('Unnamed-1');
});

test('reopens the last session when asked, and only offers to connect', async () => {
  let page = await app!.firstWindow();
  await setStartUp(page, 'last');
  const panel = await openByKeyboard(page, /Sessions E2E/, 'sess', 'beta');
  await expect(panel.getByRole('heading', { name: 'sess.beta' })).toBeVisible();
  await expect.poll(() => sessionFiles().join('')).toContain('"collection": "beta"');

  page = await launch();
  await expect(page.getByRole('dialog', { name: 'Sessions' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /beta/ })).toBeVisible();
  const offer = page.getByRole('region', { name: 'Connect this session' });
  await expect(offer).toContainText('Sessions E2E');
  expect(await connectedIds(page)).toEqual([]);
  await press(offer.getByRole('button', { name: 'Connect' }));
  await expect.poll(async () => (await connectedIds(page)).length).toBe(1);
  await expect(offer).toBeHidden();
  await setStartUp(page, 'picker');
});

test('asks in the tab for a password not saved, and removes a deleted connection’s tabs', async () => {
  let page = await app!.firstWindow();
  const port = Number(new URL(mongod.getUri()).port);
  const connectionId = await page.evaluate(async (port) => {
    const saved = await (window as unknown as { burrowly: BurrowlyApi }).burrowly.connections.save({
      profile: {
        name: 'Needs password',
        folder: '',
        color: 'none',
        readOnly: false,
        editorMode: 'form',
        connection: {
          scheme: 'mongodb',
          hosts: [{ host: '127.0.0.1', port }],
          auth: { mechanism: 'DEFAULT', username: 'sess-user' },
          tls: { mode: 'default', allowInvalidCertificates: false, allowInvalidHostnames: false },
          options: [],
        },
      },
      secrets: {},
    });
    return saved.profile.id;
  }, port);

  // A session an earlier run left, with a tab on that connection and a filter typed.
  const sessionId = 'eeeeeeee-0000-4000-8000-000000000001';
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(
    join(sessionsDir, `${sessionId}.json`),
    JSON.stringify({
      version: 1,
      id: sessionId,
      name: 'Locked',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      openedAt: '2099-01-01T00:00:00.000Z',
      snapshot: {
        tabs: [
          {
            kind: 'collection',
            connectionId,
            database: 'sess',
            collection: 'alpha',
            type: 'collection',
            editorMode: 'fields',
            draft: { filter: '{ n: 1 }', projection: '', sort: '', skip: 0, limit: 0 },
            script: '',
            optionsOpen: false,
            section: 'documents',
            view: 'tree',
            jsonMode: 'relaxed',
            pageSize: 50,
            pipeline: { mode: 'builder', stages: [], raw: '[]', sampleInput: false },
          },
        ],
        activeTab: 0,
      },
    }),
    { mode: 0o600 },
  );

  page = await launch();
  const picker = page.getByRole('dialog', { name: 'Sessions' });
  const list = picker.getByRole('listbox', { name: 'Sessions' });
  await expect(list).toBeFocused();
  await expect(list.getByRole('option', { name: /Locked/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(picker.getByRole('checkbox', { name: 'Needs password' })).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(picker).toBeHidden();

  // No dialog: the tab itself asks, and the password is used once, not saved.
  const panel = page.getByRole('tabpanel');
  await expect(panel).toContainText('needs a password that is not saved');
  const password = panel.getByLabel('Enter the password for this connection');
  await password.focus();
  await expect(password).toBeFocused();
  await page.keyboard.type('sess-pass');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await connectedIds(page)).includes(connectionId)).toBe(true);
  await expect.poll(async () => editorText(await queryEditor(panel, 'Filter'))).toBe('{ n: 1 }');
  const listed = await page.evaluate(() =>
    (window as unknown as { burrowly: BurrowlyApi }).burrowly.connections.list(),
  );
  expect(
    listed.connections.find((stored) => stored.profile.id === connectionId)?.savedSecrets.password,
  ).toBeFalsy();
  expect(sessionFiles().join('')).not.toContain('sess-pass');

  // Deleting the connection says what goes with it, and takes its tabs out of the session.
  const tree = page.getByRole('tree', { name: 'Connections' });
  await press(tree.getByRole('treeitem', { name: /Needs password/ }));
  await expect(page.getByRole('heading', { level: 2, name: 'Needs password' })).toBeVisible();
  await press(page.getByRole('button', { name: 'More actions' }));
  await page.getByRole('menuitem', { name: 'Delete' }).press('Enter');
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('One tab in a saved session uses it');
  await press(confirm.getByRole('button', { name: 'Delete' }));
  await expect(page.getByRole('tab', { name: /alpha/ })).toHaveCount(0);
  await expect.poll(() => sessionFiles().filter((text) => text.includes(connectionId))).toEqual([]);
  // A named session stays, without the tab.
  expect(sessionFiles().join('')).toContain('"name": "Locked"');
});

test('the picker and the rename dialog pass the accessibility checks in both themes', async () => {
  const page = await app!.firstWindow();
  const setTheme = (theme: 'light' | 'dark' | 'system') =>
    page.evaluate(
      (value) =>
        (window as unknown as { burrowly: BurrowlyApi }).burrowly.settings.set({ theme: value }),
      theme,
    );
  await page.emulateMedia({ colorScheme: null });
  try {
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(theme);
      await runFromPalette(page, 'Open session');
      const picker = page.getByRole('dialog', { name: 'Sessions' });
      await expect(picker.getByRole('listbox', { name: 'Sessions' })).toBeFocused();
      expect(await auditAccessibility(page)).toEqual([]);
      // Every stop in the picker shows where focus is: the list, the boxes and the buttons.
      expect(await focusStopsWithoutRing(page, 8)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(picker).toBeHidden();

      await runFromPalette(page, 'Rename session');
      const rename = page.getByRole('dialog', { name: 'Rename session' });
      await expect(rename.getByRole('textbox', { name: 'Name' })).toBeFocused();
      expect(await auditAccessibility(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(rename).toBeHidden();
    }
  } finally {
    await setTheme('system');
    await page.emulateMedia({ colorScheme: 'light' });
  }
});
