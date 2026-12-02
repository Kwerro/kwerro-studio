// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectionColor, KwerroApi } from '@kwerro/shared';
import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { openByKeyboard, queryEditor, typeQuery } from '../e2e/helpers';

/*
 * Screenshots of the real app with sample data, for the README and kwerro.com.
 * Each scene is a test; they run in order in one app, in both themes.
 */
test.describe.configure({ mode: 'serial' });

const OUT = join(__dirname, 'out');
const WIDTH = 1440;
const HEIGHT = 900;

let app: ElectronApplication | undefined;
let page: Page;
let mongod: MongoMemoryServer;
const userDataDir = mkdtempSync(join(tmpdir(), 'kwerro-screens-'));

/** A small deterministic random generator, so every run shows the same data. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

async function seed(uri: string): Promise<void> {
  const next = random(42);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const first = [
    'Aisha',
    'Ben',
    'Chen',
    'Dara',
    'Elena',
    'Farid',
    'Grace',
    'Hiro',
    'Ines',
    'Jonas',
    'Kavya',
    'Liam',
    'Mara',
    'Noor',
    'Omar',
    'Priya',
  ];
  const last = [
    'Okafor',
    'Schmidt',
    'Wang',
    'Silva',
    'Novak',
    'Haddad',
    'Kim',
    'Tanaka',
    'Moreau',
    'Berg',
    'Iyer',
    'Walsh',
  ];
  const cities = [
    { city: 'Berlin', country: 'DE', region: 'EU' },
    { city: 'Lisbon', country: 'PT', region: 'EU' },
    { city: 'Chennai', country: 'IN', region: 'APAC' },
    { city: 'Tokyo', country: 'JP', region: 'APAC' },
    { city: 'Austin', country: 'US', region: 'US' },
    { city: 'Toronto', country: 'CA', region: 'US' },
  ] as const;
  const products = [
    { sku: 'KB-104', name: 'Mechanical keyboard', price: 129 },
    { sku: 'MS-220', name: 'Wireless mouse', price: 49.5 },
    { sku: 'MN-270', name: '27" monitor', price: 319 },
    { sku: 'HD-310', name: 'Noise-cancelling headphones', price: 249 },
    { sku: 'DK-050', name: 'USB-C dock', price: 179 },
    { sku: 'CM-015', name: 'Webcam', price: 89 },
  ] as const;
  const statuses = [
    'delivered',
    'delivered',
    'delivered',
    'shipped',
    'shipped',
    'open',
    'cancelled',
  ] as const;

  const client = new MongoClient(uri);
  const shop = client.db('shop');
  const customers = Array.from({ length: 120 }, (_, i) => {
    const place = pick(cities);
    const name = `${pick(first)} ${pick(last)}`;
    return {
      _id: `C${String(1000 + i)}`,
      name,
      email: `${name.toLowerCase().replace(' ', '.')}@example.com`,
      ...place,
      since: new Date(Date.UTC(2023, Math.floor(next() * 24), 1 + Math.floor(next() * 27))),
      vip: next() > 0.85,
    };
  });
  await shop.collection('customers').insertMany(customers);
  await shop.collection('products').insertMany(
    products.map((p) => ({
      _id: p.sku,
      ...p,
      stock: Math.floor(next() * 400),
      tags: ['hardware'],
    })),
  );
  const orders = Array.from({ length: 2400 }, (_, i) => {
    const customer = pick(customers);
    const lines = Array.from({ length: 1 + Math.floor(next() * 3) }, () => {
      const product = pick(products);
      return { sku: product.sku, qty: 1 + Math.floor(next() * 3), price: product.price };
    });
    const total = Math.round(lines.reduce((sum, l) => sum + l.qty * l.price, 0) * 100) / 100;
    return {
      orderNo: 50_000 + i,
      customerId: customer._id,
      status: pick(statuses),
      region: customer.region,
      total,
      items: lines,
      createdAt: new Date(Date.UTC(2026, 10, 1) - Math.floor(next() * 120 * 86_400_000)),
    };
  });
  await shop.collection('orders').insertMany(orders);
  await shop.collection('orders').createIndex({ customerId: 1, createdAt: -1 });
  await shop.collection('orders').createIndex({ status: 1 });
  const analytics = client.db('analytics');
  await analytics.collection('events').insertMany(
    Array.from({ length: 800 }, (_, i) => ({
      type: pick(['page_view', 'page_view', 'search', 'add_to_cart', 'checkout']),
      path: pick(['/', '/products', '/products/KB-104', '/cart', '/checkout']),
      sessionId: `s-${Math.floor(next() * 300)}`,
      at: new Date(Date.UTC(2026, 10, 30) - i * 60_000),
    })),
  );
  await analytics.collection('daily_sales').insertOne({ day: '2026-11-30', revenue: 48_210.5 });
  await client
    .db('inventory')
    .collection('warehouses')
    .insertOne({ code: 'BER-1', city: 'Berlin' });
  await client.close();
}

async function launch(): Promise<Page> {
  await app?.close();
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...env, KWERRO_USER_DATA_DIR: userDataDir },
  });
  const window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0];
      win?.setContentSize(size.width, size.height);
      win?.center();
    },
    { width: WIDTH, height: HEIGHT },
  );
  return window;
}

async function saveConnection(
  p: Page,
  name: string,
  folder: string,
  color: ConnectionColor,
  readOnly: boolean,
  port: number,
): Promise<void> {
  await p.evaluate(
    (args) =>
      (window as unknown as { kwerro: KwerroApi }).kwerro.connections.save({
        profile: {
          name: args.name,
          folder: args.folder,
          color: args.color,
          readOnly: args.readOnly,
          editorMode: 'form',
          connection: {
            scheme: 'mongodb',
            hosts: [{ host: '127.0.0.1', port: args.port }],
            auth: { mechanism: 'none' },
            tls: { mode: 'default', allowInvalidCertificates: false, allowInvalidHostnames: false },
            options: [],
          },
        },
        secrets: {},
      }),
    { name, folder, color, readOnly, port },
  );
}

async function setTheme(p: Page, theme: 'light' | 'dark'): Promise<void> {
  await p.evaluate(
    (value) => (window as unknown as { kwerro: KwerroApi }).kwerro.settings.set({ theme: value }),
    theme,
  );
  // Playwright pins prefers-color-scheme to light unless told otherwise.
  await p.emulateMedia({ colorScheme: theme });
  await p.waitForTimeout(400);
}

/** Saves the scene in both themes, leaving the app in light. */
async function shoot(name: string): Promise<void> {
  // No caret or hover left over from the steps.
  await page.mouse.move(WIDTH - 2, HEIGHT - 2);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: join(OUT, `${name}-${theme}.png`) });
  }
  await setTheme(page, 'light');
}

async function runFromPalette(title: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Shift+P');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox', { name: 'Type a command' }).fill(title);
  await expect(palette.getByRole('option').first()).toContainText(title);
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
}

async function renameSession(name: string): Promise<void> {
  await runFromPalette('Rename session');
  const dialog = page.getByRole('dialog', { name: 'Rename session' });
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('session-name')).toHaveText(name);
}

const ordersPanel = () => page.getByRole('tabpanel', { name: 'orders' });

async function groupTabs(tabs: string[], group: string, color: string): Promise<void> {
  const strip = page.getByRole('tablist').first();
  const [firstTab, ...rest] = tabs;
  await strip.getByRole('tab', { name: new RegExp(firstTab as string) }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add tab to new group…' }).click();
  const dialog = page.getByRole('dialog', { name: 'New tab group' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill(group);
  await dialog.locator(`input[value="${color}"]`).check({ force: true });
  await dialog.getByRole('button', { name: 'Create group' }).click();
  for (const tab of rest) {
    await strip.getByRole('tab', { name: new RegExp(tab) }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: `Add to group: ${group}` }).click();
  }
}

test.beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  await seed(mongod.getUri());
  page = await launch();
  const port = Number(new URL(mongod.getUri()).port);
  await saveConnection(page, 'Orders · EU', 'Production', 'red', true, port);
  await saveConnection(page, 'Orders · US', 'Production', 'red', true, port);
  await saveConnection(page, 'Analytics', 'Production', 'orange', true, port);
  await saveConnection(page, 'Staging', 'Pre-production', 'amber', false, port);
  await saveConnection(page, 'QA cluster', 'Pre-production', 'amber', false, port);
  await saveConnection(page, 'Local', '', 'teal', false, port);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
});

test.afterAll(async () => {
  await app?.close();
  await mongod?.stop();
  rmSync(userDataDir, { recursive: true, force: true });
});

test('main window: connections, a collection as a table, tab groups', async () => {
  await renameSession('Order audit');
  const panel = await openByKeyboard(page, /^Staging/, 'shop', 'orders');
  await panel
    .getByRole('radio', { name: 'Table' })
    .click()
    .catch(async () => {
      await panel.getByRole('button', { name: 'Table' }).click();
    });
  await openByKeyboard(page, /^Staging/, 'shop', 'customers');
  await openByKeyboard(page, /^Staging/, 'analytics', 'events');
  await openByKeyboard(page, /^Staging/, 'shop', 'products');
  await groupTabs(['orders', 'customers', 'products'], 'Shop', 'blue');
  await groupTabs(['events'], 'Analytics', 'purple');
  await page
    .getByRole('tablist')
    .first()
    .getByRole('tab', { name: /orders/ })
    .click();
  await expect(ordersPanel()).toBeVisible();
  await typeQuery(
    await queryEditor(ordersPanel(), 'Filter'),
    '{ status: "open", total: { $gt: 500 } }',
  );
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.waitForTimeout(1200);
  await shoot('main');
});

test('aggregation, stage by stage with previews', async () => {
  const panel = ordersPanel();
  await panel.getByRole('tab', { name: 'Aggregation' }).click();
  const modes = panel.getByRole('group', { name: 'Pipeline editor' });
  await modes.getByRole('button', { name: 'Raw' }).click();
  await typeQuery(
    await queryEditor(panel, 'Pipeline'),
    '[{ $match: { status: { $in: ["shipped", "delivered"] } } }, { $group: { _id: "$region", orders: { $sum: 1 }, revenue: { $sum: "$total" } } }, { $sort: { revenue: -1 } }]',
  );
  await page.waitForTimeout(800);
  await modes.getByRole('button', { name: 'Builder' }).click();
  // The grouped result tells the story: fold the $match stage's preview away.
  await panel.getByRole('button', { name: 'Hide preview' }).first().click();
  await page.waitForTimeout(2000);
  await shoot('aggregation');
  await panel.getByRole('tab', { name: 'Documents' }).click();
});

test('the shell', async () => {
  await runFromPalette('Open a shell');
  await expect(page.getByTestId('shell-status')).toHaveText('Ready', { timeout: 30_000 });
  const input = page.locator('[data-shell-input="Shell input"]');
  await expect(input.locator('.monaco-editor')).toBeVisible();
  await input.click();
  for (const line of [
    'use shop',
    'db.orders.countDocuments({ status: "open" })',
    'db.customers.find({ vip: true }, { name: 1, city: 1 }).limit(3)',
  ]) {
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(900);
  }
  await page.keyboard.type('db.orders.');
  await page.waitForTimeout(900);
  await shoot('shell');
  await page.keyboard.press('Escape');
});

test('the home screen: recent connections and sessions', async () => {
  await runFromPalette('New session');
  await expect(page.getByRole('heading', { name: 'Welcome to Kwerro' })).toBeVisible();
  await renameSession('Analytics review');
  await openByKeyboard(page, /^Staging/, 'analytics', 'daily_sales');
  await page.waitForTimeout(1500);
  await runFromPalette('New session');
  await expect(page.getByRole('heading', { name: 'Welcome to Kwerro' })).toBeVisible();
  await page.waitForTimeout(1200);
  await shoot('home');
});

test('sessions come back at start-up', async () => {
  await page.evaluate(() =>
    (window as unknown as { kwerro: KwerroApi }).kwerro.settings.set({
      sessions: { startup: 'picker' },
    }),
  );
  // Sessions are written about a second after the last change.
  await page.waitForTimeout(2000);
  page = await launch();
  const picker = page.getByRole('dialog', { name: 'Sessions' });
  await expect(picker).toBeVisible({ timeout: 30_000 });
  await picker
    .getByRole('option', { name: /Order audit/ })
    .click()
    .catch(() => undefined);
  await page.waitForTimeout(800);
  await shoot('sessions');
});
