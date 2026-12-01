// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KwerroApi } from '@kwerro/shared';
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
const userDataDir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-polish-'));
const filesDir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-polish-files-'));

const clipboard = () => app.evaluate(({ clipboard: board }) => board.readText());

async function saveConnection(name: string, port: number, password?: string): Promise<void> {
  await page.evaluate(
    async ({ name: connectionName, port: connectionPort, password: secret }) => {
      await (window as unknown as { kwerro: KwerroApi }).kwerro.connections.save({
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
  // Wider than any window: 30 fields of 5 documents, so the table scrolls right with room below.
  await seed
    .db('shop')
    .collection<Record<string, number | string>>('wide')
    .insertMany(
      Array.from({ length: 5 }, (_, i): Record<string, number | string> => {
        const document: Record<string, number | string> = { _id: i + 1 };
        for (let f = 1; f <= 30; f += 1) {
          document[`f${String(f).padStart(2, '0')}`] = `r${i + 1}c${f}`;
        }
        return document;
      }),
    );
  await seed.db('shop').collection('orders').createIndex({ name: 1 }, { name: 'name_1' });
  // Repeated values: a unique index on k cannot be built.
  await seed
    .db('shop')
    .collection<{ _id: number; k: number }>('dups')
    .insertMany([
      { _id: 1, k: 1 },
      { _id: 2, k: 1 },
    ]);
  await seed.db('shop').collection('dups').createIndex({ k: 1 }, { name: 'k_1' });
  await seed.close();
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...env, KWERRO_USER_DATA_DIR: userDataDir },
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
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Duplicate tab',
    'Open shell on shop',
    'Add tab to new group…',
    'Close tab',
  ]);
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

test('searches a document being viewed or edited, and not in one-line fields', async () => {
  await page.getByRole('tab', { name: 'orders', exact: true }).click();
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('button', { name: 'Tree', exact: true }).click();
  const name = panel.getByRole('treeitem', { name: /^name Ann/ });

  await openRowMenu(page, name);
  await page.getByRole('menuitem', { name: 'View document…' }).click();
  const view = page.getByRole('dialog', { name: 'View document' });
  const viewer = await queryEditor(view, 'Document');
  await expect.poll(() => editorText(viewer)).toContain('city: "Oslo"');
  await viewer.click();
  await page.keyboard.press('ControlOrMeta+f');
  const find = view.locator('.find-widget.visible');
  await expect(find).toBeVisible();
  await page.keyboard.type('Oslo');
  await expect(find.locator('.matchesCount')).toHaveText('1 of 1');
  await expect(view.locator('.findMatch, .currentFindMatch').first()).toBeVisible();
  // Read-only: there is nothing to replace.
  await expect(find.getByRole('button', { name: /Toggle Replace/ })).toBeHidden();
  // Escape closes the search bar, not the dialog.
  await page.keyboard.press('Escape');
  await expect(find).toHaveCount(0);
  await expect(view).toBeVisible();
  await view.getByRole('button', { name: 'Close' }).click();

  await openRowMenu(page, name);
  await page.getByRole('menuitem', { name: 'Edit document…' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit document' });
  const editor = await queryEditor(edit, 'Document');
  await expect.poll(() => editorText(editor)).toContain('name: "Ann"');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+f');
  const editFind = edit.locator('.find-widget.visible');
  await expect(editFind).toBeVisible();
  await page.keyboard.type('Ann');
  await expect(editFind.locator('.matchesCount')).toHaveText('1 of 1');
  await expect(editFind.getByRole('button', { name: /Toggle Replace/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editFind).toHaveCount(0);
  await edit.getByRole('button', { name: 'Cancel' }).click();
  await expect(edit).toHaveCount(0);

  // The one-line filter has no room for the bar, so the keys do nothing there.
  const filter = await queryEditor(panel, 'Filter');
  await filter.click();
  await page.keyboard.press('ControlOrMeta+f');
  await page.waitForTimeout(300);
  await expect(panel.locator('.find-widget.visible')).toHaveCount(0);
});

test('chooses the columns a table shows, and keeps them on the tab', async () => {
  const tree = page.getByRole('tree', { name: 'Connections' });
  await tree.getByRole('treeitem', { name: 'wide', exact: true }).click();
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { name: 'shop.wide' })).toBeVisible();
  await panel.getByRole('button', { name: 'Table', exact: true }).click();
  const grid = panel.getByRole('grid', { name: 'Documents as a table' });
  await expect(grid.getByRole('columnheader', { name: /^f02/ })).toBeVisible();

  // Only the table offers the menu.
  const columnsButton = panel.getByRole('button', { name: /^Columns/ });
  await expect(columnsButton).toHaveText(/^Columns ▾$/);
  await columnsButton.click();
  const menu = page.getByRole('dialog', { name: 'Columns shown' });
  await expect(menu.getByRole('checkbox')).toHaveCount(31);
  await menu.getByRole('checkbox', { name: 'f02' }).uncheck();
  await menu.getByRole('checkbox', { name: 'f03' }).uncheck();
  await expect(grid.getByRole('columnheader', { name: /^f02/ })).toHaveCount(0);
  await expect(grid.getByRole('columnheader', { name: /^f03/ })).toHaveCount(0);
  await expect(columnsButton).toHaveText('Columns: 29 of 31 ▾');
  // A long list can be narrowed by name.
  await menu.getByRole('searchbox', { name: 'Find a field' }).fill('f1');
  await expect(menu.getByRole('checkbox')).toHaveCount(10);
  await menu.getByRole('searchbox', { name: 'Find a field' }).fill('');
  expect(await auditAccessibility(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // Kept across another view and back.
  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(columnsButton).toHaveCount(0);
  await panel.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(grid.getByRole('columnheader', { name: /^f01/ })).toBeVisible();
  await expect(grid.getByRole('columnheader', { name: /^f02/ })).toHaveCount(0);

  await columnsButton.click();
  await menu.getByRole('button', { name: 'Show all' }).click();
  await expect(columnsButton).toHaveText(/^Columns ▾$/);
  await page.keyboard.press('Escape');
  await expect(grid.getByRole('columnheader', { name: /^f02/ })).toBeVisible();
});

test('keeps where each view was scrolled: after a click on empty space, a tab and a view switch', async () => {
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { name: 'shop.wide' })).toBeVisible();
  const grid = panel.getByRole('grid', { name: 'Documents as a table' });
  await grid.evaluate((element) => element.scrollTo(1500, 0));
  await expect.poll(() => grid.evaluate((element) => element.scrollLeft)).toBe(1500);

  // Empty space under the five rows: focus lands on a cell in view, and nothing scrolls.
  const box = (await grid.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 20);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-cell')))
    .toMatch(/^\d+:\d+$/);
  expect(await grid.evaluate((element) => element.scrollLeft)).toBe(1500);
  const focused = page.locator(':focus');
  await expect(focused).toBeInViewport();
  // The arrow keys go on from there.
  await page.keyboard.press('ArrowRight');
  expect(await grid.evaluate((element) => element.scrollLeft)).toBeGreaterThanOrEqual(1500);

  // Another tab and back.
  await page.getByRole('tab', { name: 'orders', exact: true }).click();
  await page.getByRole('tab', { name: 'wide', exact: true }).click();
  await expect(grid).toBeVisible();
  expect(await grid.evaluate((element) => element.scrollLeft)).toBeGreaterThanOrEqual(1500);
  await grid.evaluate((element) => element.scrollTo(1500, 0));

  // Another view and back: each view is where it was left.
  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  const json = panel.getByTestId('json-view');
  await json.evaluate((element) => element.scrollTo(0, 300));
  await panel.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(grid).toBeVisible();
  expect(await grid.evaluate((element) => element.scrollLeft)).toBe(1500);
  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(json).toBeVisible();
  expect(await json.evaluate((element) => element.scrollTop)).toBe(300);

  // The tree keeps its scroll and its expanded rows too.
  await page.getByRole('tab', { name: 'many', exact: true }).click();
  const many = page.getByRole('tabpanel');
  const documents = many.getByRole('tree', { name: 'Documents as a tree' });
  const first = documents.getByRole('treeitem', { name: /^Document 1\b/ });
  await first.focus();
  await page.keyboard.press('ArrowRight');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await documents.evaluate((element) => element.scrollTo(0, 500));
  await many.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(many.getByRole('grid')).toBeVisible();
  await many.getByRole('button', { name: 'Tree', exact: true }).click();
  await expect(documents).toBeVisible();
  expect(await documents.evaluate((element) => element.scrollTop)).toBe(500);
  await documents.evaluate((element) => element.scrollTo(0, 0));
  await expect(first).toHaveAttribute('aria-expanded', 'true');
});

test('expands a tree row by its arrow, and copies one document or every one shown', async () => {
  await page.getByRole('tab', { name: 'orders', exact: true }).click();
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('button', { name: 'Tree', exact: true }).click();
  const tree = panel.getByRole('tree', { name: 'Documents as a tree' });
  const arrow = (row: Locator) => row.locator('span[aria-hidden]').first();
  const ann = { _id: 1, name: 'Ann', address: { city: 'Oslo' } };
  const bob = { _id: 2, name: 'Bob', address: { city: 'Rome' } };

  // The arrow, and the key beside it, open and close a row.
  const first = tree.getByRole('treeitem', { name: /^Document 1\b/ });
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await arrow(first).click();
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await arrow(first).click();
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  const address = tree.getByRole('treeitem', { name: /^address/ }).first();
  await expect(address).toHaveAttribute('aria-expanded', 'false');
  await arrow(address).click();
  await expect(address).toHaveAttribute('aria-expanded', 'true');
  await expect(tree.getByRole('treeitem', { name: /^city Oslo/ })).toBeVisible();
  await address.getByText('address', { exact: true }).click();
  await expect(address).toHaveAttribute('aria-expanded', 'false');

  // A document's Copy shows on hover, copies it whole, and leaves the row as it was.
  const second = tree.getByRole('treeitem', { name: /^Document 2\b/ });
  const copy = second.getByRole('button', { name: 'Copy document 2' });
  await expect(copy).toHaveCSS('opacity', '0');
  await second.hover();
  await expect(copy).toHaveCSS('opacity', '1');
  await copy.click();
  await expect.poll(async () => JSON.parse(await clipboard()) as unknown).toEqual(bob);
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  expect(await auditAccessibility(page)).toEqual([]);

  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  const jsonCopy = panel.getByTestId('json-view').getByRole('button', { name: 'Copy document 1' });
  await jsonCopy.locator('..').hover();
  await expect(jsonCopy).toHaveCSS('opacity', '1');
  await jsonCopy.click();
  await expect.poll(async () => JSON.parse(await clipboard()) as unknown).toEqual(ann);

  // Copy all: every document shown, as one JSON array.
  await panel.getByRole('button', { name: 'Copy all', exact: true }).click();
  await expect.poll(async () => JSON.parse(await clipboard()) as unknown).toEqual([ann, bob]);

  // Aggregation results have it too.
  await panel.getByRole('tab', { name: 'Aggregation' }).click();
  await panel.getByRole('button', { name: 'Add stage' }).click();
  await typeQuery(await queryEditor(panel, 'Stage 1 ($match)'), '{ _id: 2 }');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Enter');
  const results = panel.getByRole('region', { name: 'Results' });
  await expect(results.getByTestId('pipeline-range')).toHaveText('1–1 of 1');
  await results.getByRole('button', { name: 'Copy all', exact: true }).click();
  await expect.poll(async () => JSON.parse(await clipboard()) as unknown).toEqual([bob]);
  await results.getByRole('button', { name: 'Copy document 1' }).click();
  await expect.poll(async () => JSON.parse(await clipboard()) as unknown).toEqual(bob);

  // Export writes everything the pipeline outputs; Choose fields offers the output's fields.
  const exported = join(filesDir, 'pipeline.json');
  await answerSave(exported);
  await results.getByRole('button', { name: 'Export…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export documents' });
  await expect(dialog).toContainText('Everything the pipeline outputs from shop.orders');
  await dialog.getByRole('button', { name: 'Choose fields…' }).click();
  await expect(dialog.getByRole('checkbox', { name: 'address.city' })).toBeVisible();
  await dialog.getByRole('checkbox', { name: 'address.city' }).uncheck();
  await dialog.getByText('Relaxed', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Export…' }).click();
  await expect(dialog.getByRole('status')).toHaveText(`Exported 1 documents to ${exported}`);
  // With its only field left out, address is left out too.
  expect(JSON.parse(readFileSync(exported, 'utf8'))).toEqual([{ _id: 2, name: 'Bob' }]);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await panel.getByRole('tab', { name: 'Documents' }).click();
});

test('sizes the script editor by dragging or by the keyboard, and back to its own height', async () => {
  await page.getByRole('tab', { name: 'orders', exact: true }).click();
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  const modes = bar.getByRole('group', { name: 'Query editor' });
  // Only Script mode has the bar.
  await expect(panel.getByRole('separator', { name: 'Script editor height' })).toHaveCount(0);
  await modes.getByRole('button', { name: 'Script' }).click();
  const splitter = panel.getByRole('separator', { name: 'Script editor height' });
  const editor = panel.locator('[data-query-editor="Query script"]');
  await expect(splitter).toBeVisible();
  const height = async () => (await editor.boundingBox())!.height;
  const own = await height();

  const dragBy = async (dy: number) => {
    const box = (await splitter.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + dy, { steps: 5 });
    await page.mouse.up();
  };
  const area = panel.locator('[data-results-area]');

  // Dragged far down, the editor stops where the results keep their room, whatever the window.
  await dragBy(2000);
  await expect.poll(height).toBeGreaterThan(own);
  const tallest = await height();
  await expect(splitter).toHaveAttribute('aria-valuenow', String(Math.round(tallest)));
  await expect(splitter).toHaveAttribute('aria-valuemax', String(Math.round(tallest)));
  expect((await area.boundingBox())!.height).toBeGreaterThanOrEqual(119);
  await expect(
    panel.locator(
      '[data-testid="tree-view"], [data-testid="table-view"], [data-testid="json-view"]',
    ),
  ).toBeVisible();

  // The keyboard moves it a line at a time, and to either end.
  await splitter.focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(height).toBeCloseTo(tallest - 20, 0);
  await page.keyboard.press('Home');
  await expect.poll(height).toBeCloseTo(66, 0);
  // A short drag moves it by as much.
  await dragBy(30);
  await expect.poll(height).toBeCloseTo(96, 0);
  await page.keyboard.press('Home');
  await expect.poll(height).toBeCloseTo(66, 0);
  expect(await auditAccessibility(page)).toEqual([]);

  // Every tab's script editor has the height chosen.
  await page.getByRole('tab', { name: 'many', exact: true }).click();
  const many = page.getByRole('tabpanel');
  await many.getByRole('search', { name: 'Query' }).getByRole('button', { name: 'Script' }).click();
  await expect
    .poll(
      async () => (await many.locator('[data-query-editor="Query script"]').boundingBox())!.height,
    )
    .toBeCloseTo(66, 0);
  await many.getByRole('search', { name: 'Query' }).getByRole('button', { name: 'Fields' }).click();

  // A double-click gives the editor its own height again.
  await page.getByRole('tab', { name: 'orders', exact: true }).click();
  await splitter.dblclick();
  await expect.poll(height).toBeCloseTo(own, 0);
  await modes.getByRole('button', { name: 'Fields' }).click();
  await expect(splitter).toHaveCount(0);
});

test('searches the connections tree for databases and collections, whatever the case', async () => {
  const tree = page.getByRole('tree', { name: 'Connections' });
  const search = page.getByRole('searchbox', { name: 'Search databases and collections' });
  await search.fill('MAN');
  // Only the way to "many": the connection, its database, and the collection.
  await expect(tree.getByRole('treeitem', { name: 'many', exact: true })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: 'orders', exact: true })).toHaveCount(0);
  await expect(tree.getByRole('treeitem', { name: 'wide', exact: true })).toHaveCount(0);
  await expect(tree.getByRole('treeitem', { name: /^admin/ })).toHaveCount(0);
  await expect(tree.getByRole('treeitem', { name: /^shop/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );

  // A database found by its name; the system ones are searched too.
  await search.fill('Adm');
  await expect(tree.getByRole('treeitem', { name: /^admin/ })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: /^shop/ })).toHaveCount(0);

  await search.fill('nothing called this');
  await expect(
    page.getByRole('status').filter({ hasText: 'No database or collection' }),
  ).toBeVisible();
  expect(await auditAccessibility(page)).toEqual([]);

  // Enter opens the first collection found; Escape shows the whole tree again.
  await search.fill('wid');
  await search.press('Enter');
  await expect(page.getByRole('tab', { name: 'wide', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(tree.getByRole('treeitem', { name: 'orders', exact: true })).toBeVisible();
});

test('opens a shell on a tab’s database from the tab’s menu', async () => {
  await page.getByRole('tab', { name: 'orders', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open shell on shop' }).click();
  const shellTab = page.getByRole('tab', { name: 'Shell: shop' });
  await expect(shellTab).toHaveAttribute('aria-selected', 'true');
  // A shell tab's menu offers another shell on the same database.
  await shellTab.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Open shell on shop' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Close Shell: shop/ }).click();
});

test('sizes the sidebar by dragging or by the keyboard', async () => {
  const sidebar = page.locator('aside[data-area="sidebar"]');
  const splitter = page.getByRole('separator', { name: 'Sidebar width' });
  const width = async () => Math.round((await sidebar.boundingBox())!.width);
  expect(await width()).toBe(288);
  const box = (await splitter.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(width).toBe(388);
  await expect(splitter).toHaveAttribute('aria-valuenow', '388');
  await splitter.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(width).toBe(372);
  await page.keyboard.press('Home');
  await expect.poll(width).toBe(200);
  expect(await auditAccessibility(page)).toEqual([]);
  await splitter.dblclick();
  await expect.poll(width).toBe(288);
});

test('closes and opens rows of the connections tree while searching', async () => {
  const tree = page.getByRole('tree', { name: 'Connections' });
  const search = page.getByRole('searchbox', { name: 'Search databases and collections' });
  await search.fill('man');
  const shop = tree.getByRole('treeitem', { name: /^shop/ });
  const many = tree.getByRole('treeitem', { name: 'many', exact: true });
  await expect(many).toBeVisible();
  await shop.click();
  await expect(shop).toHaveAttribute('aria-expanded', 'false');
  await expect(many).toHaveCount(0);
  await shop.focus();
  await page.keyboard.press('ArrowRight');
  await expect(shop).toHaveAttribute('aria-expanded', 'true');
  await expect(many).toBeVisible();
  // The connection closes too, and a new search opens every way to a match again.
  const local = tree.getByRole('treeitem', { name: /^Local/ });
  await local.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(local).toHaveAttribute('aria-expanded', 'false');
  await expect(shop).toHaveCount(0);
  await search.fill('many');
  await expect(many).toBeVisible();
  await search.press('Escape');
  await expect(tree.getByRole('treeitem', { name: 'orders', exact: true })).toBeVisible();
});

test('one-line fields do not scroll, and an empty JSON field gets braces to type in', async () => {
  await page.getByRole('tab', { name: 'orders', exact: true }).click();
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  await bar.getByRole('button', { name: /^Options/ }).click();
  for (const label of ['Filter', 'Projection', 'Sort']) {
    const editor = bar.locator(`[data-query-editor="${label}"]`);
    // The text fits its box: nothing to scroll, so no scroll bar shows on hover.
    const room = await editor.evaluate((host) => {
      const scroller = host.querySelector<HTMLElement>(
        '.monaco-scrollable-element.editor-scrollable',
      );
      const lines = host.querySelector<HTMLElement>('.view-lines');
      return (scroller?.clientHeight ?? 0) - (lines?.offsetHeight ?? Infinity);
    });
    expect(room, label).toBeGreaterThanOrEqual(0);
  }

  // Braces, with the cursor between them, in an empty filter.
  const filter = await queryEditor(bar, 'Filter');
  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect.poll(() => editorText(filter)).toBe('');
  await filter.click();
  await expect.poll(() => editorText(filter)).toBe('{}');
  await page.keyboard.type(' name: "Ann" ');
  await expect.poll(() => editorText(filter)).toBe('{ name: "Ann" }');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(panel.getByTestId('page-range')).toHaveText('1–1 of 1');
  // Left with nothing added, a field is empty again and shows its hint.
  const projection = await queryEditor(bar, 'Projection');
  await projection.click();
  await expect.poll(() => editorText(projection)).toBe('{}');
  await filter.click();
  await expect.poll(() => editorText(projection)).toBe('');
  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect.poll(() => editorText(filter)).toBe('');
  await bar.getByRole('button', { name: /^Options/ }).click();
});

test('colours a script chain as code, and a stray word in a filter as a mistake', async () => {
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  const modes = bar.getByRole('group', { name: 'Query editor' });
  const styleOf = (editor: Locator, word: string) =>
    editor.evaluate((host, text) => {
      const span = [...host.querySelectorAll<HTMLElement>('.view-line span span')].find(
        (element) => element.textContent === text,
      );
      return span
        ? { underlined: span.className.includes('mtku'), color: getComputedStyle(span).color }
        : null;
    }, word);

  await modes.getByRole('button', { name: 'Script' }).click();
  const script = await queryEditor(bar, 'Query script');
  await typeQuery(script, 'db.orders.find({ n: 1 }).limit(2)');
  for (const word of ['db', 'orders', 'find', 'limit']) {
    await expect.poll(() => styleOf(script, word)).toMatchObject({ underlined: false });
  }
  const invalid = await (async () => {
    await modes.getByRole('button', { name: 'Fields' }).click();
    const filter = await queryEditor(bar, 'Filter');
    await typeQuery(filter, '{ name: stray }');
    await expect.poll(() => styleOf(filter, 'stray')).toMatchObject({ underlined: true });
    const style = await styleOf(filter, 'stray');
    await typeQuery(filter, '');
    return style!;
  })();
  await modes.getByRole('button', { name: 'Script' }).click();
  // The script editor is made again on the way back: wait for its text.
  for (const word of ['db', 'find']) {
    await expect.poll(async () => (await styleOf(script, word))?.color).toBeTruthy();
    expect((await styleOf(script, word))!.color).not.toBe(invalid.color);
  }
  await typeQuery(script, '');
  await modes.getByRole('button', { name: 'Fields' }).click();
});

test('copies the name of any row of the connections tree', async () => {
  const tree = page.getByRole('tree', { name: 'Connections' });
  for (const [row, name] of [
    [tree.getByRole('treeitem', { name: 'orders', exact: true }), 'orders'],
    [tree.getByRole('treeitem', { name: /^shop/ }), 'shop'],
    [tree.getByRole('treeitem', { name: /^Local/ }), 'Local'],
  ] as const) {
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy name' }).click();
    await expect.poll(clipboard).toBe(name);
  }
});

test('edits an index by dropping it and building it again, and builds it back if that fails', async () => {
  const tree = page.getByRole('tree', { name: 'Connections' });
  await tree.getByRole('treeitem', { name: 'orders', exact: true }).click();
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('tab', { name: 'Indexes' }).click();
  const table = panel.getByRole('table', { name: 'Indexes' });

  // The _id index has no actions: it can be neither dropped nor edited.
  await expect(table.getByRole('button', { name: 'Actions for _id_' })).toHaveCount(0);

  await table.getByRole('button', { name: 'Actions for name_1' }).click();
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit index name_1' });
  // Warned first, and the form starts as the index is.
  await expect(dialog.getByRole('note')).toContainText('The index name_1 will be dropped');
  await expect(dialog.getByRole('combobox', { name: 'Field 1', exact: true })).toHaveValue('name');
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('name_1');
  await dialog.getByRole('checkbox', { name: /^Unique/ }).check();
  await dialog.getByRole('button', { name: 'Review' }).click();
  await expect(dialog.getByTestId('index-preview')).toContainText('cannot be undone');
  const save = dialog.getByRole('button', { name: 'Drop and rebuild' });
  await expect(save).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Type name_1 to confirm' }).fill('name_1');
  expect(await auditAccessibility(page)).toEqual([]);
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByText('Index name_1 changed: dropped and built again.')).toBeVisible();
  await expect(table.getByRole('row', { name: /name_1/ })).toContainText('Unique');

  // A new index that cannot be built: the index is built back as it was.
  await tree.getByRole('treeitem', { name: 'dups', exact: true }).click();
  const dups = page.getByRole('tabpanel');
  await dups.getByRole('tab', { name: 'Indexes' }).click();
  const dupsTable = dups.getByRole('table', { name: 'Indexes' });
  await dupsTable.getByRole('button', { name: 'Actions for k_1' }).click();
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  const failing = page.getByRole('dialog', { name: 'Edit index k_1' });
  await failing.getByRole('checkbox', { name: /^Unique/ }).check();
  await failing.getByRole('button', { name: 'Review' }).click();
  await failing.getByRole('textbox', { name: 'Type k_1 to confirm' }).fill('k_1');
  await failing.getByRole('button', { name: 'Drop and rebuild' }).click();
  await expect(failing.getByRole('alert')).toContainText('The index was built again as it was.');
  await failing.getByRole('button', { name: 'Cancel' }).click();
  const kept = dupsTable.getByRole('row', { name: /k_1/ });
  await expect(kept).toBeVisible();
  await expect(kept).not.toContainText('Unique');
  await dups.getByRole('tab', { name: 'Documents' }).click();
  await page.getByRole('button', { name: 'Close dups' }).click();
  await page.getByRole('tab', { name: 'orders', exact: true }).click();
  await page.getByRole('tabpanel').getByRole('tab', { name: 'Documents' }).click();
});

test('groups tabs: a named, coloured group that folds away, and goes when emptied', async () => {
  const strip = page.getByRole('tablist', { name: 'Open collections' });
  const orders = strip.getByRole('tab', { name: 'orders', exact: true });
  const many = strip.getByRole('tab', { name: 'many', exact: true });
  const wide = strip.getByRole('tab', { name: 'wide', exact: true });
  await expect(orders).toBeVisible();
  await expect(many).toBeVisible();
  await expect(wide).toBeVisible();

  // A new group from a tab's menu: a name and a colour.
  await many.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add tab to new group…' }).click();
  const create = page.getByRole('dialog', { name: 'New tab group' });
  await create.getByRole('textbox', { name: 'Name' }).fill('Work');
  // The swatch is the radio's label: what a click lands on.
  await create.getByTitle('Green').click();
  await expect(create.getByRole('radio', { name: 'Green' })).toBeChecked();
  expect(await auditAccessibility(page)).toEqual([]);
  await create.getByRole('button', { name: 'Create group' }).click();
  const chip = strip.getByRole('tab', { name: 'Group Work, 1 tabs' });
  await expect(chip).toHaveAttribute('aria-expanded', 'true');
  // The session keeps the group with its tabs.
  const keptGroups = () =>
    readdirSync(join(userDataDir, 'sessions'))
      .filter((file) => file.endsWith('.json'))
      .map(
        (file) =>
          (
            JSON.parse(readFileSync(join(userDataDir, 'sessions', file), 'utf8')) as {
              snapshot: { groups?: unknown };
            }
          ).snapshot.groups,
      );
  await expect
    .poll(keptGroups)
    .toContainEqual([{ name: 'Work', color: 'green', collapsed: false }]);

  // Another tab joins it, and sits with the group.
  await orders.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to group: Work' }).click();
  await expect(strip.getByRole('tab', { name: 'Group Work, 2 tabs' })).toBeVisible();
  const names = () =>
    strip.getByRole('tab').evaluateAll((items) => items.map((item) => item.textContent?.trim()));
  await expect.poll(names).toEqual(['Work', 'many', 'orders', 'wide']);

  // A click on the chip folds the group away; the active tab moves out of it.
  await orders.click();
  const folded = strip.getByRole('tab', { name: 'Group Work, 2 tabs' });
  await folded.click();
  await expect(folded).toHaveAttribute('aria-expanded', 'false');
  await expect(wide).toHaveAttribute('aria-selected', 'true');
  await expect.poll(names).toEqual(['Work', 'wide']);
  expect(await auditAccessibility(page)).toEqual([]);
  // The keyboard opens it again from the chip.
  await wide.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(folded).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(folded).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(names).toEqual(['Work', 'many', 'orders', 'wide']);

  // Renamed and recoloured from the chip's menu.
  await folded.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit group…' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit tab group' });
  await expect(edit.getByRole('textbox', { name: 'Name' })).toHaveValue('Work');
  await expect(edit.getByRole('radio', { name: 'Green' })).toBeChecked();
  await edit.getByRole('textbox', { name: 'Name' }).fill('Ops');
  await edit.getByRole('button', { name: 'Save' }).click();
  const ops = strip.getByRole('tab', { name: 'Group Ops, 2 tabs' });
  await expect(ops).toBeVisible();

  // Out of the group one by one: the group goes with its last tab.
  for (const tab of [orders, many]) {
    await tab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Remove from group' }).click();
  }
  await expect(strip.getByRole('tab', { name: /^Group / })).toHaveCount(0);
  await expect.poll(names).toEqual(['many', 'orders', 'wide']);
});

test('closes an in-place editor on a click elsewhere, keeping a changed value', async () => {
  await page.getByRole('tab', { name: 'many', exact: true }).click();
  const panel = page.getByRole('tabpanel');
  await typeQuery(await queryEditor(panel, 'Filter'), '{ _id: { $lte: 5 } }');
  await page.keyboard.press('ControlOrMeta+Enter');
  await panel.getByRole('button', { name: 'Tree', exact: true }).click();
  const tree = panel.getByRole('tree', { name: 'Documents as a tree' });
  const valueBox = tree.getByRole('textbox', { name: 'Value' });
  const strip = panel.getByRole('region', { name: 'Unsaved changes' });

  // Unchanged: a click elsewhere just closes it.
  await tree.getByRole('treeitem', { name: /^label item 2 String/ }).dblclick();
  await expect(valueBox).toBeVisible();
  await panel.getByRole('heading', { name: 'shop.many' }).click();
  await expect(valueBox).toHaveCount(0);
  await expect(strip).toHaveCount(0);

  // Changed: a click elsewhere keeps it, as Enter would.
  await tree.getByRole('treeitem', { name: /^label item 2 String/ }).dblclick();
  await valueBox.fill('item two');
  await panel.getByRole('heading', { name: 'shop.many' }).click();
  await expect(valueBox).toHaveCount(0);
  await expect(tree.getByRole('treeitem', { name: /^label item two String/ })).toBeVisible();
  await expect(strip).toContainText('1 document has unsaved changes.');

  // A value that does not read stays open, saying why.
  await tree.getByRole('treeitem', { name: /^label item 3 String/ }).dblclick();
  await tree.getByRole('combobox', { name: 'Type' }).selectOption('int32');
  await valueBox.fill('three');
  await panel.getByRole('heading', { name: 'shop.many' }).click();
  await expect(valueBox).toBeVisible();
  await expect(tree.getByRole('alert')).toBeVisible();
  await valueBox.press('Escape');
  await expect(valueBox).toHaveCount(0);
  await strip.getByRole('button', { name: 'Discard all' }).click();
  await expect(strip).toHaveCount(0);
});

test('deletes the documents ticked in the tree or the table, by _id', async () => {
  const client = new MongoClient(mongod.getUri());
  const many = client.db('shop').collection<{ _id: number; label: string }>('many');
  try {
    const panel = page.getByRole('tabpanel');
    await expect(panel.getByRole('heading', { name: 'shop.many' })).toBeVisible();
    const tree = panel.getByRole('tree', { name: 'Documents as a tree' });
    const deleteSelected = panel.getByRole('button', { name: /^Delete selected/ });
    await expect(deleteSelected).toHaveCount(0);

    // A range with Shift-click in the tree, then cleared.
    await tree.getByTitle('Select document 1').click();
    await tree.getByTitle('Select document 3').click({ modifiers: ['Shift'] });
    await expect(deleteSelected).toHaveText('Delete selected (3)…');
    await panel.getByRole('button', { name: 'Clear selection' }).click();
    await expect(deleteSelected).toHaveCount(0);

    // Two rows of the table: only those go, after a preview and a confirmation.
    await panel.getByRole('button', { name: 'Table', exact: true }).click();
    const grid = panel.getByRole('grid', { name: 'Documents as a table' });
    await grid.getByTitle('Select document 1').click();
    await grid.getByTitle('Select document 3').click();
    await expect(deleteSelected).toHaveText('Delete selected (2)…');
    await expect(grid.getByRole('row', { selected: true })).toHaveCount(2);
    expect(await auditAccessibility(page)).toEqual([]);
    await deleteSelected.click();
    const dialog = page.getByRole('dialog', { name: 'Delete selected documents' });
    await expect(dialog).toContainText('{ _id: { $in: [1, 3] } }');
    await expect(dialog).toContainText('This matches 2 documents.');
    await dialog.getByRole('button', { name: 'Delete them' }).click();
    await expect(dialog).toContainText(/Deleted 2 documents\./);
    await dialog.getByRole('button', { name: 'Close' }).click();
    expect(await many.countDocuments({ _id: { $in: [1, 3] } })).toBe(0);
    expect(await many.countDocuments({ _id: { $lte: 5 } })).toBe(3);
    await expect(grid.getByRole('row')).toHaveCount(4);
    await expect(deleteSelected).toHaveCount(0);

    // The header box ticks the whole page.
    await grid.getByTitle('Select every document on this page').click();
    await expect(deleteSelected).toHaveText('Delete selected (3)…');
    await grid.getByTitle('Select every document on this page').click();
    await expect(deleteSelected).toHaveCount(0);
  } finally {
    await client.close();
  }
});
