// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  type Locator,
  type Page,
} from '@playwright/test';
import { auditAccessibility, editorText, openRowMenu, queryEditor, typeQuery } from './helpers';

/*
 * Milestone 10.6: drop-downs, the query bar, Duplicate tab, the Copy menus
 * and connection files. Its own app, user data and server.
 */
test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let page: Page;
let mongod: MongoMemoryServer;
const userDataDir = mkdtempSync(join(tmpdir(), 'burrowly-e2e-polish-'));
const filesDir = mkdtempSync(join(tmpdir(), 'burrowly-e2e-polish-files-'));

const clipboard = () => app.evaluate(({ clipboard: board }) => board.readText());

async function saveConnection(name: string, port: number, password?: string): Promise<void> {
  await page.evaluate(
    async ({ name: connectionName, port: connectionPort, password: secret }) => {
      await (window as unknown as { burrowly: BurrowlyApi }).burrowly.connections.save({
        profile: {
          name: connectionName,
          folder: '',
          color: 'none',
          readOnly: false,
          editorMode: 'form',
          connection: {
            scheme: 'mongodb',
            hosts: [{ host: '127.0.0.1', port: connectionPort }],
            auth: secret ? { mechanism: 'SCRAM-SHA-256', username: 'ann' } : { mechanism: 'none' },
            tls: { mode: 'default', allowInvalidCertificates: false, allowInvalidHostnames: false },
            options: [],
          },
        },
        secrets: secret ? { password: secret } : {},
      });
    },
    { name, port, password },
  );
}

test.beforeAll(async () => {
  mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  const seed = new MongoClient(mongod.getUri());
  await seed
    .db('shop')
    .collection<{ _id: number; name: string; address: { city: string } }>('orders')
    .insertMany([
      { _id: 1, name: 'Ann', address: { city: 'Oslo' } },
      { _id: 2, name: 'Bob', address: { city: 'Rome' } },
    ]);
  await seed
    .db('shop')
    .collection<{ _id: number; label: string }>('many')
    .insertMany(Array.from({ length: 200 }, (_, i) => ({ _id: i + 1, label: `item ${i + 1}` })));
  await seed.close();
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...env, BURROWLY_USER_DATA_DIR: userDataDir },
  });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
});

test.afterAll(async () => {
  await app?.close();
  await mongod?.stop();
  rmSync(userDataDir, { recursive: true, force: true });
  rmSync(filesDir, { recursive: true, force: true });
});

async function openOrders(): Promise<Locator> {
  const tree = page.getByRole('tree', { name: 'Connections' });
  await tree.getByRole('treeitem', { name: /Local/ }).dblclick();
  await tree.getByRole('treeitem', { name: /^shop/ }).click();
  await tree.getByRole('treeitem', { name: 'orders', exact: true }).click();
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { name: 'shop.orders' })).toBeVisible();
  return panel;
}

test('drop-downs keep their arrow clear of the border; the add-index field is not covered', async () => {
  await saveConnection('Local', Number(new URL(mongod.getUri()).port));
  await page.reload();
  const panel = await openOrders();

  const perPage = panel.getByLabel('Per page');
  await expect(perPage).toBeVisible();
  expect(
    await perPage.evaluate((element) => {
      const style = getComputedStyle(element);
      return { appearance: style.appearance, padding: parseFloat(style.paddingRight) };
    }),
  ).toEqual({ appearance: 'none', padding: 28 });

  await panel.getByRole('tab', { name: 'Indexes' }).click();
  await panel.getByRole('button', { name: 'New index…' }).click();
  const dialog = page.getByRole('dialog', { name: /New index/ });
  const field = dialog.getByRole('combobox', { name: 'Field 1', exact: true });
  const kind = dialog.getByRole('combobox', { name: 'How field 1 is indexed' });
  const fieldBox = (await field.boundingBox())!;
  const kindBox = (await kind.boundingBox())!;
  expect(fieldBox.x + fieldBox.width).toBeLessThanOrEqual(kindBox.x);
  expect(fieldBox.width).toBeGreaterThan(kindBox.width);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await panel.getByRole('tab', { name: 'Documents' }).click();
});

test('Options sits right under the filter; the clock opens the history', async () => {
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  const filter = await queryEditor(bar, 'Filter');
  const options = bar.getByRole('button', { name: /^Options/ });
  const filterBox = (await filter.boundingBox())!;
  const optionsBox = (await options.boundingBox())!;
  expect(optionsBox.y).toBeGreaterThanOrEqual(filterBox.y + filterBox.height);
  expect(optionsBox.y - (filterBox.y + filterBox.height)).toBeLessThan(16);
  expect(Math.abs(optionsBox.x - filterBox.x)).toBeLessThan(12);

  await typeQuery(filter, '{ name: "Ann" }');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(panel.getByRole('treeitem', { name: /^name Ann/ })).toBeVisible();
  await typeQuery(filter, '{}');
  await bar.getByRole('button', { name: 'Recent queries' }).click();
  const history = page.getByRole('dialog', { name: 'History' });
  await history
    .getByRole('button', { name: /name: "Ann"/ })
    .first()
    .click();
  await expect(history).toBeHidden();
  await expect.poll(() => editorText(filter)).toBe('{ name: "Ann" }');
  await typeQuery(filter, '{}');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
});

/** What the session files hold, as parsed JSON. */
function sessionTabs(): { title?: string; collection?: string }[] {
  const dir = join(userDataDir, 'sessions');
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) => {
      const file = JSON.parse(readFileSync(join(dir, name), 'utf8')) as {
        snapshot: { tabs: { title?: string; collection?: string }[] };
      };
      return file.snapshot.tabs;
    });
}

test('duplicates a tab by the keyboard, and the session keeps the copy', async () => {
  const original = page.getByRole('tab', { name: 'orders', exact: true });
  await original.focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveText(['Duplicate tab', 'Close tab']);
  await page.keyboard.press('Enter');
  const copy = page.getByRole('tab', { name: 'orders (duplicate)' });
  await expect(copy).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tablist', { name: 'Open collections' }).getByRole('tab')).toHaveText(
    ['orders', 'orders (duplicate)'],
  );
  await expect(
    page.getByRole('tabpanel').getByRole('heading', { name: 'shop.orders' }),
  ).toBeVisible();
  await expect
    .poll(() => sessionTabs().map((tab) => tab.title ?? tab.collection), { timeout: 10_000 })
    .toEqual(['orders', 'orders (duplicate)']);
  await page.getByRole('button', { name: 'Close orders (duplicate)' }).click();
  await expect(page.getByRole('tablist', { name: 'Open collections' }).getByRole('tab')).toHaveText(
    ['orders'],
  );
});

test('copies values, fields, keys, paths and documents in the tree, table and JSON views', async () => {
  const panel = page.getByRole('tabpanel');
  const name = panel.getByRole('treeitem', { name: /^name Ann/ });
  await openRowMenu(page, name);
  await expect(page.getByRole('menuitem')).toHaveText([
    'Copy value',
    'Copy value as JSON',
    'Copy field',
    'Copy key',
    'Copy path',
    'Copy document',
    'Edit value',
    'Rename field',
    'Add field…',
    'Remove field',
    'View document…',
    'Edit document…',
    'Clone document…',
    'Delete document…',
  ]);
  await expect(page.getByRole('menu').getByRole('separator')).toHaveCount(3);
  await page.getByRole('menuitem', { name: 'Copy field' }).click();
  await expect.poll(clipboard).toBe('"name": "Ann"');
  await expect(page.getByRole('status').filter({ hasText: 'Copied' })).toBeVisible();

  await openRowMenu(page, name);
  await page.getByRole('menuitem', { name: 'Copy document' }).click();
  await expect
    .poll(async () => JSON.parse(await clipboard()) as unknown)
    .toEqual({
      _id: 1,
      name: 'Ann',
      address: { city: 'Oslo' },
    });

  // View document shows the whole document, and typing does not change it.
  await openRowMenu(page, name);
  await page.getByRole('menuitem', { name: 'View document…' }).click();
  const view = page.getByRole('dialog', { name: 'View document' });
  const viewer = await queryEditor(view, 'Document');
  await expect.poll(() => editorText(viewer)).toContain('city: "Oslo"');
  expect(await auditAccessibility(page)).toEqual([]);
  await viewer.click();
  await page.keyboard.type('xyz');
  // An editable editor shows typed keys at once; nothing to wait for when it is read-only.
  await page.waitForTimeout(800);
  expect(await editorText(viewer)).not.toContain('xyz');
  await view.getByRole('button', { name: 'Close' }).click();
  await expect(view).toHaveCount(0);

  // Add field on a value with no fields of its own adds next to it.
  await openRowMenu(page, name);
  await page.getByRole('menuitem', { name: 'Add field…' }).click();
  const add = page.getByRole('dialog', { name: 'Add a field' });
  await add.getByRole('textbox', { name: 'Field name' }).fill('note');
  await add.getByRole('textbox', { name: 'Value' }).fill('hi');
  await add.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(add).toBeHidden();
  // Staged in the same document, beside "name" (same level), not inside it.
  const note = panel.getByRole('treeitem', { name: /^note hi/ });
  await expect(note).toBeVisible();
  await expect(note).toHaveAttribute('aria-level', (await name.getAttribute('aria-level'))!);
  await openRowMenu(page, name);
  await page.getByRole('menuitem', { name: 'Discard changes' }).click();
  await expect(note).toHaveCount(0);

  await panel.getByRole('button', { name: 'Table', exact: true }).click();
  await panel.getByRole('gridcell', { name: 'Bob' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy value', exact: true }).click();
  await expect.poll(clipboard).toBe('Bob');

  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  await panel.getByTestId('json-view').getByText('"city"').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy path' }).click();
  await expect.poll(clipboard).toBe('address.city');
  await panel.getByRole('button', { name: 'Tree', exact: true }).click();
});

async function answerSave(path: string): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, path);
}

async function answerOpen(path: string): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [filePath] });
  }, path);
}

test('exports connections as Compass JSON and connection strings, passwords only when asked', async () => {
  await saveConnection('Guarded', 27_999, 'pw-secret');
  await page.getByRole('button', { name: 'More connection actions' }).click();
  await page.getByRole('menuitem', { name: 'Export connections…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export connections' });
  await expect(dialog.getByRole('checkbox', { name: 'Guarded' })).toBeChecked();
  expect(await auditAccessibility(page)).toEqual([]);
  await dialog.getByRole('checkbox', { name: 'Local' }).uncheck();
  await dialog.getByText('MongoDB Compass', { exact: true }).click();
  const compass = join(filesDir, 'compass.json');
  await answerSave(compass);
  await dialog.getByRole('button', { name: 'Export 1…' }).click();
  await expect(dialog.getByRole('status')).toContainText('Connections exported: 1');
  const file = JSON.parse(readFileSync(compass, 'utf8')) as {
    type: string;
    connections: { favorite: { name: string }; connectionOptions: { connectionString: string } }[];
  };
  expect(file.type).toBe('Compass Connections');
  expect(file.connections.map((entry) => entry.favorite.name)).toEqual(['Guarded']);
  expect(readFileSync(compass, 'utf8')).not.toContain('pw-secret');
  if (process.platform !== 'win32') expect(statSync(compass).mode & 0o777).toBe(0o600);
  await dialog.getByRole('button', { name: 'Close' }).click();

  await page.keyboard.press('ControlOrMeta+Shift+P');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill('Export connections');
  await page.keyboard.press('Enter');
  await dialog.getByRole('checkbox', { name: 'Local' }).uncheck();
  await dialog.getByText('Connection strings', { exact: true }).click();
  await dialog.getByRole('checkbox', { name: 'Include passwords' }).check();
  await expect(dialog.getByRole('alert')).toContainText('plain text');
  const uris = join(filesDir, 'uris.txt');
  await answerSave(uris);
  await dialog.getByRole('button', { name: 'Export 1…' }).click();
  await expect(dialog.getByRole('status')).toBeVisible();
  expect(readFileSync(uris, 'utf8')).toContain('ann:pw-secret@127.0.0.1:27999');
  await dialog.getByRole('button', { name: 'Close' }).click();
});

test('imports connection strings and reports what it left out', async () => {
  const file = join(filesDir, 'import.txt');
  writeFileSync(file, '# team\nmongodb://imported.example:27017\nnot a connection\n');
  await answerOpen(file);
  await page.getByRole('button', { name: 'More connection actions' }).click();
  await page.getByRole('menuitem', { name: 'Import connections…' }).click();
  const report = page.getByRole('dialog', { name: 'Import connections' });
  await expect(report.getByRole('status')).toContainText(
    'Connections imported from a Connection strings file: 1.',
  );
  await expect(report).toContainText('line 3: not a valid connection');
  await report.getByRole('button', { name: 'Close' }).click();
  await expect(
    page.getByRole('tree', { name: 'Connections' }).getByRole('treeitem', {
      name: /imported\.example:27017/,
    }),
  ).toBeVisible();
});

test('keeps a tab as it was left: no reload, the same scroll and the same expanded rows', async () => {
  const tree = page.getByRole('tree', { name: 'Connections' });
  await tree.getByRole('treeitem', { name: 'many', exact: true }).click();
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { name: 'shop.many' })).toBeVisible();
  const documents = panel.getByRole('tree', { name: 'Documents as a tree' });
  const first = documents.getByRole('treeitem', { name: /^Document 1\b/ });
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await first.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await documents.evaluate((element) => element.scrollTo(0, 600));
  await expect.poll(() => documents.evaluate((element) => element.scrollTop)).toBe(600);

  // The server changes, and the tab is left for longer than unseen results used to be kept.
  const client = new MongoClient(mongod.getUri());
  await client
    .db('shop')
    .collection<{ _id: number; label: string }>('many')
    .updateOne({ _id: 1 }, { $set: { label: 'changed' } });
  await client.close();
  await page.getByRole('tab', { name: 'orders', exact: true }).click();
  await expect(
    page.getByRole('tabpanel').getByRole('heading', { name: 'shop.orders' }),
  ).toBeVisible();
  await page.waitForTimeout(16_000);
  await page.getByRole('tab', { name: 'many', exact: true }).click();

  // Back as it was: same place, same rows open and closed, and nothing read again.
  await expect(documents).toBeVisible();
  expect(await documents.evaluate((element) => element.scrollTop)).toBe(600);
  await documents.evaluate((element) => element.scrollTo(0, 0));
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await first.focus();
  await page.keyboard.press('ArrowRight');
  await expect(documents.getByRole('treeitem', { name: /^label item 1 String/ })).toBeVisible();
  // Refresh still reads it again when asked.
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(documents.getByRole('treeitem', { name: /^label changed/ })).toBeVisible();
});
