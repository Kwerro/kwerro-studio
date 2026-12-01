// SPDX-License-Identifier: GPL-3.0-or-later

import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KwerroApi } from '@kwerro/shared';
import { BSON, Double, GridFSBucket, Long, MongoClient, type Document } from 'mongodb';
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  auditAccessibility,
  editorText,
  focusStopsWithoutRing,
  openByKeyboard,
  openRowMenu,
  press,
  queryEditor,
  typeQuery,
} from './helpers';
import {
  SSH_PASSWORD,
  SSH_USER,
  startTestSshServer,
} from '../src/main/connections/ssh-test-server';

/**
 * Selects a radio by clicking its label. The inputs are visually hidden, so a
 * forced click on one lands on whatever is at its position, which misses once
 * a smaller window has scrolled the dialog. The label is a real target that
 * Playwright scrolls into view and checks.
 */
async function choose(scope: Locator, name: string): Promise<void> {
  const radio = scope.getByRole('radio', { name });
  await radio.locator('xpath=ancestor::label[1]').click();
  await expect(radio).toBeChecked();
}

// Tests build on what earlier ones saved and seeded, so a retry runs the file again from the
// start, with a new app and server, instead of one test alone in a worker that has neither.
test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let mongod: MongoMemoryServer;
const userDataDir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-'));
const awsDir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-aws-'));

/**
 * The app sees only these AWS settings: a profile with keys, an SSO profile
 * that was never signed in, and keys in the environment for the default chain.
 */
function awsEnvironment(): Record<string, string> {
  writeFileSync(
    join(awsDir, 'config'),
    [
      '[profile kwerro-e2e-sso]',
      'sso_session = kwerro-e2e-session',
      'sso_account_id = 123456789012',
      'sso_role_name = Dev',
      '',
      '[sso-session kwerro-e2e-session]',
      'sso_start_url = https://kwerro-e2e.awsapps.com/start',
      'sso_region = us-east-1',
    ].join('\n'),
  );
  writeFileSync(
    join(awsDir, 'credentials'),
    '[kwerro-e2e-keys]\naws_access_key_id = AKIAIOSFODNN7EXAMPLE\naws_secret_access_key = e2e-secret\n',
  );
  return {
    AWS_CONFIG_FILE: join(awsDir, 'config'),
    AWS_SHARED_CREDENTIALS_FILE: join(awsDir, 'credentials'),
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_ACCESS_KEY_ID: 'AKIAI44QH8DHBEXAMPLE',
    AWS_SECRET_ACCESS_KEY: 'e2e-environment-secret',
  };
}

test.beforeAll(async () => {
  // Windows runners can take more than the default 10 s to start mongod.
  mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  // Some hosts (e.g. editor extension terminals) export ELECTRON_RUN_AS_NODE, which
  // would start Electron as plain Node. Strip it so the real app boots.
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  for (const key of Object.keys(env)) if (key.startsWith('AWS_')) delete env[key];
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...env,
      ...awsEnvironment(),
      // An empty Kerberos credentials cache, whoever runs the tests.
      KRB5CCNAME: `FILE:${join(userDataDir, 'krb5cc-empty')}`,
      KWERRO_USER_DATA_DIR: userDataDir,
    },
  });
});

test.afterAll(async () => {
  await app?.close();
  await mongod?.stop();
  rmSync(userDataDir, { recursive: true, force: true });
  rmSync(awsDir, { recursive: true, force: true });
});

test('boots to the home screen and shows build info in About', async () => {
  const page = await app.firstWindow();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kwerro Studio');
  await expect(page.getByRole('heading', { name: 'Welcome to Kwerro' })).toBeVisible();
  await page.getByRole('button', { name: 'About Kwerro Studio' }).click();
  const about = page.getByRole('dialog', { name: 'About Kwerro Studio' });
  await expect(about.getByTestId('app-info')).toBeVisible();
  await expect(about.getByRole('link', { name: 'Third-party notices' })).toHaveAttribute(
    'href',
    /\/THIRD_PARTY_NOTICES\.md$/,
  );
  await page.keyboard.press('Escape');
  await expect(about).toHaveCount(0);
});

test('follows the chosen theme, and keeps it across a reload', async () => {
  const page = await app.firstWindow();
  const setTheme = (theme: 'system' | 'light' | 'dark') =>
    page.evaluate(
      (value) => (window as unknown as { kwerro: KwerroApi }).kwerro.settings.set({ theme: value }),
      theme,
    );
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  // Playwright answers prefers-color-scheme itself (light) unless told not to.
  await page.emulateMedia({ colorScheme: null });
  try {
    await setTheme('dark');
    await expect.poll(background).toBe('rgb(20, 19, 31)');
    expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');
    await setTheme('light');
    await expect.poll(background).toBe('rgb(247, 247, 251)');
    await page.reload();
    await expect.poll(background).toBe('rgb(247, 247, 251)');
    expect(
      await page.evaluate(() => (window as unknown as { kwerro: KwerroApi }).kwerro.settings.get()),
    ).toMatchObject({ theme: 'light' });
  } finally {
    await setTheme('system');
    await page.emulateMedia({ colorScheme: 'light' });
  }
  expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('system');
});

test('stops motion when asked, and marks the selection with system colours when forced', async () => {
  const page = await app.firstWindow();
  // A stand-in element with the classes the app animates, and one marked as selected.
  const styles = () =>
    page.evaluate(() => {
      const moving = document.createElement('div');
      moving.className = 'animate-pulse transition-transform';
      const selected = document.createElement('div');
      selected.setAttribute('aria-selected', 'true');
      document.body.append(moving, selected);
      const style = getComputedStyle(moving);
      const result = {
        animation: style.animationDuration,
        transition: style.transitionDuration,
        selected: getComputedStyle(selected).forcedColorAdjust,
      };
      moving.remove();
      selected.remove();
      return result;
    });
  try {
    expect(await styles()).toMatchObject({ animation: '2s', selected: 'auto' });
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
    expect(await styles()).toEqual({ animation: '1e-05s', transition: '1e-05s', selected: 'none' });
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });
  }
});

test('runs a command chosen in the application menu', async () => {
  const page = await app.firstWindow();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kwerro Studio');
  const ids = await app.evaluate(({ Menu }) => {
    const ids: string[] = [];
    const walk = (items: Electron.MenuItem[]) => {
      for (const item of items) {
        if (item.id) ids.push(item.id);
        if (item.submenu) walk(item.submenu.items);
      }
    };
    walk(Menu.getApplicationMenu()?.items ?? []);
    return ids;
  });
  expect(ids).toEqual(expect.arrayContaining(['connection.new', 'settings.open', 'tab.close']));

  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById('connection.new')?.click();
  });
  const editor = page.getByRole('dialog', { name: 'New connection' });
  await expect(editor).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
});

test('keeps a crash on this machine only, without a minidump, and reports it only by hand', async () => {
  const page = await app.firstWindow();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kwerro Studio');
  const crashes = () =>
    page.evaluate(() => (window as unknown as { kwerro: KwerroApi }).kwerro.crashes.list());
  const setKeep = (keep: boolean) =>
    page.evaluate(
      (value) =>
        (window as unknown as { kwerro: KwerroApi }).kwerro.settings.set({
          crashes: { keep: value },
        }),
      keep,
    );
  // A window of its own crashes, as a renderer would.
  const crashAWindow = () =>
    app.evaluate(async ({ BrowserWindow }) => {
      const window = new BrowserWindow({ show: false });
      const gone = new Promise((resolve) =>
        window.webContents.once('render-process-gone', resolve),
      );
      void window.loadURL('chrome://crash').catch(() => undefined);
      await gone;
      window.destroy();
    });
  // Report on GitHub opens the browser through main; catch the address instead.
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = (url: string) => {
      opened.push(url);
      return Promise.resolve();
    };
  });
  await page.evaluate(() =>
    (window as unknown as { kwerro: KwerroApi }).kwerro.crashes.delete({ all: true }),
  );
  try {
    await crashAWindow();
    await expect.poll(async () => (await crashes()).crashes.length).toBe(1);
    const [entry] = (await crashes()).crashes;
    expect(entry).toMatchObject({ process: 'renderer', reason: 'crashed' });

    // No minidump: the crash reporter is never started, so it knows no report and wrote no file.
    expect(
      await app.evaluate(({ crashReporter }) => crashReporter.getUploadedReports().length),
    ).toBe(0);
    const dumps = await app.evaluate(({ app: electron }) => electron.getPath('crashDumps'));
    const files = existsSync(dumps) ? readdirSync(dumps, { recursive: true }).map(String) : [];
    expect(files.filter((name) => /\.dmp$/i.test(name))).toEqual([]);

    // Settings lists it; Report opens a filled-in issue for the user to read and send.
    await page.keyboard.press('ControlOrMeta+Comma');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const list = settings.getByRole('list', { name: 'Crashes kept' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list).toContainText('The window: crashed');
    await press(list.getByRole('button', { name: /^Report on GitHub/ }));
    const opened = await app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []);
    expect(opened).toHaveLength(1);
    const report = new URL(opened[0]!);
    expect(report.origin + report.pathname).toBe(
      'https://github.com/Kwerro/kwerro-studio/issues/new',
    );
    expect(report.searchParams.get('body')).toContain('"reason": "crashed"');
    expect(report.searchParams.get('body')).not.toContain(entry!.id);
    await press(settings.getByRole('button', { name: 'Delete all crashes' }));
    await expect(settings.getByText('No crashes kept.')).toBeVisible();
    await page.keyboard.press('Escape');

    // Turned off, nothing is kept.
    await setKeep(false);
    await crashAWindow();
    await page.waitForTimeout(500);
    expect((await crashes()).crashes).toEqual([]);
  } finally {
    await setKeep(true);
  }
});

test('says a development build does not update, and asks GitHub nothing', async () => {
  const page = await app.firstWindow();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kwerro Studio');
  const status = await page.evaluate(() =>
    (window as unknown as { kwerro: KwerroApi }).kwerro.updates.check(),
  );
  expect(status).toEqual({ state: 'unsupported', reason: 'development' });
  await expect(
    page.evaluate(() =>
      (window as unknown as { kwerro: KwerroApi }).kwerro.updates.install({
        stopRunning: true,
      }),
    ),
  ).rejects.toThrow(/No update is ready/);
  await page.keyboard.press('ControlOrMeta+Comma');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings.getByTestId('update-status')).toHaveText(
    'Development builds do not update.',
  );
  await expect(
    settings.getByRole('checkbox', { name: /Check for new versions once a day/ }),
  ).toBeDisabled();
  await expect(settings.getByRole('button', { name: 'Check now' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
});

test('renderer is isolated from Node.js and ipcRenderer', async () => {
  const page = await app.firstWindow();
  const exposure = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      require: typeof w['require'],
      process: typeof w['process'],
      ipcRenderer: typeof w['ipcRenderer'],
      apiKeys: Object.keys(w['kwerro'] as object).sort(),
    };
  });
  expect(exposure).toEqual({
    require: 'undefined',
    process: 'undefined',
    ipcRenderer: 'undefined',
    apiKeys: [
      'access',
      'aggregate',
      'app',
      'browse',
      'compare',
      'connections',
      'crashes',
      'dialog',
      'dump',
      'edit',
      'export',
      'gridfs',
      'import',
      'jobs',
      'ops',
      'query',
      'restore',
      'script',
      'sessions',
      'settings',
      'shell',
      'updates',
    ],
  });
});

test('content security policy blocks eval and inline scripts', async () => {
  const page = await app.firstWindow();
  // Code run by page.evaluate() is exempt from CSP (it arrives via DevTools), so
  // probe with code the page itself would execute: a string timer (an eval sink)
  // and an injected inline <script>. Both must be refused.
  const result = await page.evaluate(async () => {
    const violations: string[] = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      violations.push(e.effectiveDirective),
    );
    const w = window as unknown as Record<string, unknown>;
    (setTimeout as unknown as (code: string, ms: number) => void)('window.__evalRan = true', 0);
    const script = document.createElement('script');
    script.textContent = 'window.__inlineRan = true';
    document.body.append(script);
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { evalRan: w['__evalRan'] === true, inlineRan: w['__inlineRan'] === true, violations };
  });
  expect(result.evalRan).toBe(false);
  expect(result.inlineRan).toBe(false);
  expect(result.violations).toEqual(expect.arrayContaining(['script-src-elem']));
});

test('blocks window.open and refuses non-allowlisted schemes', async () => {
  const page = await app.firstWindow();
  // http: is not on the external allowlist, so it is neither opened in-app nor handed to the OS.
  const opened = await page.evaluate(() => window.open('http://example.com') !== null);
  expect(opened).toBe(false);
  expect(app.windows()).toHaveLength(1);
});

test('saves a connection with its password encrypted, never in plain text', async () => {
  const page = await app.firstWindow();
  const listed = await page.evaluate(async () => {
    const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
    await api.connections.save({
      profile: {
        name: 'E2E',
        folder: 'Tests',
        color: 'teal',
        readOnly: false,
        editorMode: 'form',
        connection: {
          scheme: 'mongodb',
          hosts: [{ host: 'localhost', port: 27017 }],
          auth: { mechanism: 'DEFAULT', username: 'e2e-user' },
          tls: { mode: 'default', allowInvalidCertificates: false, allowInvalidHostnames: false },
          options: [],
        },
      },
      secrets: { password: 'e2e-plaintext-secret' },
    });
    return api.connections.list();
  });

  expect(listed.connections).toHaveLength(1);
  expect(listed.connections[0]?.savedSecrets.password).toBe(true);
  expect(JSON.stringify(listed)).not.toContain('e2e-plaintext-secret');

  // Linux CI runners have no keyring, so 'weak' (still not plain text) is expected there.
  expect(['secure', 'weak']).toContain(listed.secretStorage);
  for (const file of ['connections.json', 'secrets.json']) {
    expect(readFileSync(join(userDataDir, file), 'utf8')).not.toContain('e2e-plaintext-secret');
  }
});

test('connects to a real server and pushes live state to the renderer', async () => {
  const page = await app.firstWindow();
  const port = Number(new URL(mongod.getUri()).port);
  const result = await page.evaluate(async (port) => {
    const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
    const seen: string[] = [];
    const unsubscribe = api.connections.onStateChanged((state) => seen.push(state.status));
    const { profile } = await api.connections.save({
      profile: {
        name: 'Live',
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
    });
    const connected = await api.connections.connect({ id: profile.id });
    const states = await api.connections.states();
    await api.connections.disconnect({ id: profile.id });
    // Let the last pushed event arrive before unsubscribing.
    await new Promise((resolve) => setTimeout(resolve, 100));
    unsubscribe();
    return { connected, states, seen };
  }, port);

  expect(result.connected).toMatchObject({
    status: 'connected',
    server: { topology: 'standalone' },
  });
  expect(result.states).toHaveLength(1);
  expect(result.seen).toEqual(['connecting', 'connected', 'disconnected']);
});

test('connects through an SSH tunnel and pins the host key', async () => {
  const bastion = await startTestSshServer();
  try {
    const page = await app.firstWindow();
    const port = Number(new URL(mongod.getUri()).port);
    const result = await page.evaluate(
      async ({ port, sshPort, sshUser, sshPassword }) => {
        const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
        const { profile } = await api.connections.save({
          profile: {
            name: 'Tunnelled',
            folder: '',
            color: 'none',
            readOnly: false,
            editorMode: 'form',
            connection: {
              scheme: 'mongodb',
              hosts: [{ host: '127.0.0.1', port }],
              auth: { mechanism: 'none' },
              tls: {
                mode: 'default',
                allowInvalidCertificates: false,
                allowInvalidHostnames: false,
              },
              options: [],
            },
            ssh: {
              host: '127.0.0.1',
              port: sshPort,
              username: sshUser,
              authMethod: 'password',
            },
          },
          secrets: { sshPassword },
        });
        const connected = await api.connections.connect({ id: profile.id });
        await api.connections.disconnect({ id: profile.id });
        const listed = await api.connections.list();
        const saved = listed.connections.find((c) => c.profile.id === profile.id);
        return { connected, fingerprint: saved?.profile.ssh?.hostKeyFingerprint };
      },
      { port, sshPort: bastion.port, sshUser: SSH_USER, sshPassword: SSH_PASSWORD },
    );

    expect(result.connected).toMatchObject({ status: 'connected' });
    expect(bastion.forwards()).toBeGreaterThan(0);
    expect(result.fingerprint).toBe(bastion.fingerprint);
  } finally {
    await bastion.close();
  }
});

test('manages a connection end to end through the UI', async () => {
  const page = await app.firstWindow();
  const port = String(new URL(mongod.getUri()).port);

  await page.getByRole('button', { name: 'New connection' }).first().click();
  const editor = page.getByRole('dialog', { name: 'New connection' });
  await editor.getByLabel('Name', { exact: true }).fill('UI flow');
  await editor.getByLabel('Folder').fill('E2E / UI');
  await choose(editor, 'Teal');
  await editor.getByLabel('Host', { exact: true }).fill('127.0.0.1');
  await editor.getByLabel('Port', { exact: true }).fill(port);

  await editor.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByTestId('editor-status')).toContainText('Connected to MongoDB');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor).toBeHidden();

  // Saved into its folder and selected.
  const list = page.getByTestId('connection-list');
  await expect(list.getByRole('treeitem', { name: 'E2E', exact: true })).toBeVisible();
  await expect(list.getByRole('treeitem', { name: /UI flow/ })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(page.getByRole('heading', { level: 2, name: 'UI flow' })).toBeVisible();

  const status = page.getByTestId('connection-status');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(status).toHaveText('Connected');
  await expect(page.getByText(/MongoDB \d+\.\d+.*standalone/)).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(status).toHaveText('Not connected');

  await page.getByRole('button', { name: 'Edit' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit connection' });
  await edit.getByLabel('Name', { exact: true }).fill('UI flow renamed');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'UI flow renamed' })).toBeVisible();

  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('Delete “UI flow renamed”?');
  await confirm.getByRole('button', { name: 'Delete' }).click();
  await expect(list.getByRole('treeitem', { name: /UI flow renamed/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Welcome to Kwerro' })).toBeVisible();
});

test('connects a recent connection from the home screen in one click', async () => {
  const page = await app.firstWindow();
  // The last test ends on the home screen. "Live" connected earlier; "UI flow" did too, but
  // it was deleted, so it is left out.
  await expect(page.getByRole('heading', { name: 'Welcome to Kwerro' })).toBeVisible();
  const recent = page.getByRole('region', { name: 'Recent connections' });
  await expect(recent).toContainText('Live');
  await expect(recent).not.toContainText('UI flow');
  await recent.getByRole('button', { name: 'Connect to Live' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Live' })).toBeVisible();
  await expect(page.getByTestId('connection-status')).toHaveText('Connected');
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByTestId('connection-status')).toHaveText('Not connected');
});

test('takes a pasted connection string and keeps its password out of the profile', async () => {
  const page = await app.firstWindow();
  await page.getByRole('button', { name: 'New connection' }).first().click();
  const editor = page.getByRole('dialog', { name: 'New connection' });
  await editor.getByLabel('Name', { exact: true }).fill('From URI');
  await choose(editor, 'Connection string');
  await editor
    .getByRole('textbox', { name: 'Connection string' })
    .fill('mongodb://uri-user:uri-secret@db1.example.com:27018/?replicaSet=rs0&appName=e2e');
  await choose(editor, 'Form');
  await expect(editor.getByLabel('Host', { exact: true })).toHaveValue('db1.example.com');
  await editor.getByRole('tab', { name: 'Authentication' }).click();
  await expect(editor.getByLabel('Username')).toHaveValue('uri-user');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor).toBeHidden();

  const saved = await page.evaluate(async () => {
    const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
    const { connections } = await api.connections.list();
    return connections.find((c) => c.profile.name === 'From URI');
  });
  expect(saved?.savedSecrets.password).toBe(true);
  expect(saved?.profile.connection).toMatchObject({
    hosts: [{ host: 'db1.example.com', port: 27018 }],
    replicaSet: 'rs0',
    options: [{ key: 'appName', value: 'e2e' }],
  });
  expect(JSON.stringify(saved)).not.toContain('uri-secret');
});

test('browses databases and collections in the sidebar and opens them in tabs', async () => {
  const seed = new MongoClient(mongod.getUri());
  try {
    const shop = seed.db('shop');
    await shop.collection('orders').insertMany([{ total: 5 }, { total: 500 }]);
    await shop.collection('users').insertOne({ name: 'Ada' });
    await shop.createCollection('big_orders', {
      viewOn: 'orders',
      pipeline: [{ $match: { total: { $gt: 100 } } }],
    });
  } finally {
    await seed.close();
  }

  const page = await app.firstWindow();
  const port = Number(new URL(mongod.getUri()).port);
  await page.evaluate(async (port) => {
    const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
    await api.connections.save({
      profile: {
        name: 'Browse E2E',
        folder: '',
        color: 'sky',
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
    });
  }, port);
  await page.reload();

  const tree = page.getByRole('tree', { name: 'Connections' });
  const connection = tree.getByRole('treeitem', { name: /Browse E2E/ });
  // Double-clicking connects and expands.
  await connection.dblclick();
  await expect(connection).toHaveAttribute('aria-expanded', 'true');
  const shop = tree.getByRole('treeitem', { name: /^shop/ });
  await shop.click();
  await expect(shop).toHaveAttribute('aria-expanded', 'true');
  await expect(tree.getByRole('treeitem', { name: 'big_orders View' })).toBeVisible();

  await tree.getByRole('treeitem', { name: 'orders', exact: true }).click();
  const tabs = page.getByRole('tablist', { name: 'Open collections' });
  await expect(tabs.getByRole('tab', { name: 'orders' })).toHaveAttribute('aria-selected', 'true');
  await expect(
    page.getByRole('tabpanel').getByRole('heading', { name: 'shop.orders' }),
  ).toBeVisible();

  // The keyboard reaches the next collection and opens it too.
  await tree.getByRole('treeitem', { name: 'orders', exact: true }).focus();
  // system.views (where the server keeps view definitions) sorts between orders and users.
  await page.keyboard.press('ArrowDown');
  await expect(tree.getByRole('treeitem', { name: 'system.views' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(tree.getByRole('treeitem', { name: 'users' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(tabs.getByRole('tab')).toHaveCount(2);
  await expect(
    page.getByRole('tabpanel').getByRole('heading', { name: 'shop.users' }),
  ).toBeVisible();

  await tabs.getByRole('button', { name: 'Close users' }).click();
  await expect(tabs.getByRole('tab', { name: 'orders' })).toHaveAttribute('aria-selected', 'true');

  // ArrowLeft on a collection moves to its database, then collapses it.
  await tree.getByRole('treeitem', { name: 'orders', exact: true }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(shop).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(shop).toHaveAttribute('aria-expanded', 'false');

  // Selecting the connection shows its details; disconnecting removes its databases.
  await connection.click();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(tree.getByRole('treeitem', { name: /^shop/ })).toHaveCount(0);
  await expect(tabs.getByRole('tab', { name: 'orders' })).toBeVisible();
});

test('pages through a collection and shows documents as Extended JSON', async () => {
  const seed = new MongoClient(mongod.getUri());
  try {
    await seed
      .db('shop')
      .collection<{ _id: number; n: number; label: string }>('paged')
      .insertMany(Array.from({ length: 120 }, (_, n) => ({ _id: n, n, label: `item ${n}` })));
  } finally {
    await seed.close();
  }

  const page = await app.firstWindow();
  const tree = page.getByRole('tree', { name: 'Connections' });
  const connection = tree.getByRole('treeitem', { name: /Browse E2E/ });
  await connection.dblclick();
  const shop = tree.getByRole('treeitem', { name: /^shop/ });
  await shop.click();
  await expect(shop).toHaveAttribute('aria-expanded', 'true');
  await tree.getByRole('treeitem', { name: 'paged' }).click();

  const panel = page.getByRole('tabpanel');
  const range = panel.getByTestId('page-range');
  const json = panel.getByTestId('json-view');
  await expect(panel.getByTestId('tree-view')).toBeVisible();
  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(range).toHaveText('1–50 of about 120');
  await expect(json).toContainText('"label": "item 0"');
  await expect(panel.getByTestId('sort-chip')).toHaveText('_id ↑');

  await panel.getByRole('button', { name: 'Next page' }).click();
  await expect(range).toHaveText('51–100 of about 120');
  await expect(json).toContainText('Document 51');
  await panel.getByRole('button', { name: 'Next page' }).click();
  await expect(range).toHaveText('101–120 of about 120');
  await expect(panel.getByRole('button', { name: 'Next page' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Previous page' }).click();
  await expect(range).toHaveText('51–100 of about 120');

  // A new page size starts from the top.
  await panel.getByLabel('Per page').selectOption('25');
  await expect(range).toHaveText('1–25 of about 120');

  // Relaxed shows plain numbers; canonical spells out each type.
  await expect(json).toContainText('"n": 0');
  await panel.getByRole('button', { name: 'Canonical' }).click();
  await expect(json).toContainText('"n": { "$numberInt": "0" }');
  await expect(panel.getByRole('button', { name: 'Canonical' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('shows the same page as a tree and as a sortable table', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const range = panel.getByTestId('page-range');
  const chip = panel.getByTestId('sort-chip');

  // Tree: documents start open one level, with each field's type.
  await panel.getByRole('button', { name: 'Tree', exact: true }).click();
  const tree = panel.getByRole('tree', { name: 'Documents as a tree' });
  const first = tree.getByRole('treeitem').first();
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(tree).toContainText('item 0');
  await expect(tree).toContainText('Int32');
  await first.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(first).toHaveAttribute('aria-expanded', 'false');

  // Table: header clicks cycle the sort, and the page starts over.
  await panel.getByRole('button', { name: 'Table', exact: true }).click();
  const table = panel.getByRole('grid', { name: 'Documents as a table' });
  const firstRow = table.getByRole('row').nth(1);
  await expect(firstRow).toContainText('item 0');
  await table.getByRole('button', { name: 'label' }).click();
  await expect(chip).toHaveText('label ↑');
  await table.getByRole('button', { name: 'label' }).click();
  await expect(chip).toHaveText('label ↓');
  await expect(firstRow).toContainText('item 99');
  await table.getByRole('button', { name: 'n', exact: true }).click({ modifiers: ['Shift'] });
  await expect(chip).toHaveText('label ↓, n ↑');
  await expect(range).toHaveText('1–25 of about 120');

  // Switching views keeps the page and the sort.
  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(chip).toHaveText('label ↓, n ↑');
  await expect(panel.getByTestId('json-view')).toContainText('"label": "item 99"');

  await panel.getByRole('button', { name: 'Clear sort' }).click();
  await expect(chip).toHaveText('_id ↑');
});

test('runs a query typed in the query bar', async () => {
  const page = await app.firstWindow();
  const outside: string[] = [];
  const watch = (request: { url: () => string }) => {
    if (!/^(file|data|blob|devtools):/.test(request.url())) outside.push(request.url());
  };
  page.on('request', watch);

  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const range = panel.getByTestId('page-range');
  const chip = panel.getByTestId('sort-chip');
  const bar = panel.getByRole('search', { name: 'Query' });
  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  const json = panel.getByTestId('json-view');

  // A filter, run with Ctrl/Cmd+Enter.
  const filter = await queryEditor(bar, 'Filter');
  await typeQuery(filter, '{ n: { $gte: 100 }, label: /^item/ }');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(range).toHaveText('1–20 of 20');
  await expect(json).toContainText('"label": "item 100"');

  // A syntax error is marked as you type, and the query is not run.
  await typeQuery(filter, '{ n: 1 + 1 }');
  await expect(filter.locator('.squiggly-error')).toBeVisible();
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(bar.getByRole('alert')).toHaveText(
    'The query was not run: fix the marked filter first.',
  );
  await expect(range).toHaveText('1–20 of 20');

  // A query the server refuses shows the server's explanation.
  await typeQuery(filter, '{ n: { $gtt: 1 } }');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(panel.getByRole('alert').last()).toContainText(
    'The server refused this query: unknown operator: $gtt',
  );

  // Projection, sort and limit in the options row.
  await typeQuery(filter, '{}');
  await bar.getByRole('button', { name: /^Options/ }).click();
  await typeQuery(await queryEditor(bar, 'Projection'), '{ label: 1 }');
  const sort = await queryEditor(bar, 'Sort');
  await typeQuery(sort, '{ n: -1 }');
  await bar.getByRole('spinbutton', { name: 'Limit' }).fill('5');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  // No filter: the total is the collection's estimate, cut to the limit.
  await expect(range).toHaveText('1–5 of about 5');
  await expect(chip).toHaveText('n ↓');
  await expect(json).toContainText('"label": "item 119"');
  await expect(json).not.toContainText('"n":');

  // A header click re-sorts the results and writes the sort field.
  await panel.getByRole('button', { name: 'Table', exact: true }).click();
  const table = panel.getByRole('grid', { name: 'Documents as a table' });
  await table.getByRole('button', { name: 'label' }).click();
  await expect(chip).toHaveText('label ↑');
  await expect.poll(() => editorText(sort)).toBe('{ label: 1 }');

  // The folded options row says what is in use; Reset clears everything.
  await bar.getByRole('button', { name: /^Options/ }).click();
  await expect(bar.getByRole('button', { name: /^Options/ })).toHaveText(
    'Options · Projection, Sort, Limit',
  );
  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(range).toHaveText('1–25 of about 120');
  await expect(chip).toHaveText('_id ↑');
  await expect.poll(() => editorText(filter)).toBe('');

  page.off('request', watch);
  expect(outside).toEqual([]);
});

test('edits a query as a script, opened from the context menu', async () => {
  const page = await app.firstWindow();
  const tree = page.getByRole('tree', { name: 'Connections' });
  const panel = page.getByRole('tabpanel');
  const range = panel.getByTestId('page-range');
  const chip = panel.getByTestId('sort-chip');
  const bar = panel.getByRole('search', { name: 'Query' });
  const modes = bar.getByRole('group', { name: 'Query editor' });

  // Right-click an open collection: its tab switches to Script mode.
  await tree.getByRole('treeitem', { name: 'paged' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open with query script' }).click();
  await expect(modes.getByRole('button', { name: 'Script' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const script = await queryEditor(bar, 'Query script');
  await expect.poll(() => editorText(script)).toBe('db.paged.find({})');

  // The whole query as one chain.
  await typeQuery(
    script,
    'db.paged.find({ n: { $lt: 10 } }, { label: 1 }).sort({ n: -1 }).limit(3)',
  );
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(range).toHaveText('1–3 of 3');
  await expect(chip).toHaveText('n ↓');
  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(panel.getByTestId('json-view')).toContainText('"label": "item 9"');

  // Methods Script mode does not have are marked, and nothing runs.
  await typeQuery(script, 'db.paged.reIndex()');
  await expect(script.locator('.squiggly-error')).toBeVisible();
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(bar.getByRole('alert')).toHaveText(
    'The query was not run: fix the marked script first.',
  );
  // Fields cannot hold it, so Fields shows its own query (the last one run) and the
  // script waits as typed.
  await modes.getByRole('button', { name: 'Fields' }).click();
  await expect(bar.getByRole('alert')).toHaveCount(0);
  await expect
    .poll(async () => editorText(await queryEditor(bar, 'Filter')))
    .toBe('{ n: { $lt: 10 } }');
  await modes.getByRole('button', { name: 'Script' }).click();
  await expect
    .poll(async () => editorText(await queryEditor(bar, 'Query script')))
    .toBe('db.paged.reIndex()');
  await expect(range).toHaveText('1–3 of 3');

  // A header click rewrites only the script's sort call.
  await typeQuery(script, 'db.paged.find({ n: { $lt: 10 } }) // small ones\n.limit(3)');
  await page.keyboard.press('ControlOrMeta+Enter');
  await panel.getByRole('button', { name: 'Table', exact: true }).click();
  const table = panel.getByRole('grid', { name: 'Documents as a table' });
  await table.getByRole('button', { name: 'label' }).click();
  await expect(chip).toHaveText('label ↑');
  await expect
    .poll(() => editorText(script))
    .toBe('db.paged.find({ n: { $lt: 10 } }) // small ones\n.limit(3)\n  .sort({ label: 1 })');

  // Back to Fields: each part lands in its own field.
  await modes.getByRole('button', { name: 'Fields' }).click();
  await expect
    .poll(async () => editorText(await queryEditor(bar, 'Filter')))
    .toBe('{ n: { $lt: 10 } }');
  await expect.poll(async () => editorText(await queryEditor(bar, 'Sort'))).toBe('{ label: 1 }');
  await expect(bar.getByRole('spinbutton', { name: 'Limit' })).toHaveValue('3');

  // The context menu opens from the keyboard too.
  await tree.getByRole('treeitem', { name: 'orders', exact: true }).focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Open with query script' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);

  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(range).toHaveText('1–25 of about 120');
});

test('runs the query at the cursor, a selection of queries, or all of them', async () => {
  const page = await app.firstWindow();
  const tree = page.getByRole('tree', { name: 'Connections' });
  const panel = page.getByRole('tabpanel');
  const range = panel.getByTestId('page-range');
  const bar = panel.getByRole('search', { name: 'Query' });

  await tree.getByRole('treeitem', { name: 'paged' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open with query script' }).click();
  const script = await queryEditor(bar, 'Query script');
  // The script editor starts tall enough for several queries.
  expect((await script.boundingBox())?.height ?? 0).toBeGreaterThan(150);

  await typeQuery(
    script,
    'find({ n: { $lt: 3 } })\nfind({ n: { $gte: 118 } })\nfind({ label: "item 50" })',
  );
  const line = (text: string) => script.locator('.view-line', { hasText: text });

  // Ctrl/Cmd+Enter runs the query the cursor is in.
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(range).toHaveText('1–1 of 1');
  await line('$lt').click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(range).toHaveText('1–3 of 3');
  // Each run shows its results in tabs named by the query.
  const results = panel.getByRole('tablist', { name: 'Results' });
  const labels = results.getByTestId('result-label');
  await expect(labels).toHaveText(['paged.find({ n: { $lt: 3 } })']);

  // A selection over two queries runs both, each with its own result.
  await line('$gte').click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(results.getByRole('tab')).toHaveCount(2);

  // Run All runs every query; each result shows its first page's size.
  await bar.getByRole('button', { name: 'Run All' }).click();
  await expect(labels).toHaveText([
    'paged.find({ n: { $lt: 3 } })',
    'paged.find({ n: { $gte: 118 } })',
    'paged.find({ label: "item 50" })',
  ]);
  await expect(results.getByTestId('result-status')).toHaveText(['3', '2', '1']);
  await expect(range).toHaveText('1–3 of 3');
  const second = results.getByRole('tab', { name: /\$gte/ });
  await second.click();
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await expect(range).toHaveText('1–2 of 2');

  // Fields mode keeps its own query: switching neither refuses nor loses the three.
  const modes = bar.getByRole('group', { name: 'Query editor' });
  await modes.getByRole('button', { name: 'Fields' }).click();
  await expect(bar.getByRole('alert')).toHaveCount(0);
  const filter = await queryEditor(bar, 'Filter');
  await expect.poll(() => editorText(filter)).toBe('');
  await typeQuery(filter, '{ n: 7 }');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(range).toHaveText('1–1 of 1');
  await modes.getByRole('button', { name: 'Script' }).click();
  const kept = await queryEditor(bar, 'Query script');
  await expect
    .poll(() => editorText(kept))
    .toBe('find({ n: { $lt: 3 } })\nfind({ n: { $gte: 118 } })\nfind({ label: "item 50" })');
  // And back again: Fields still holds what was typed there.
  await modes.getByRole('button', { name: 'Fields' }).click();
  await expect.poll(async () => editorText(await queryEditor(bar, 'Filter'))).toBe('{ n: 7 }');
  await modes.getByRole('button', { name: 'Script' }).click();

  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(results).toHaveCount(0);
  await expect(range).toHaveText('1–25 of about 120');
});

test('suggests field names from a sample, operators, helpers and methods', async () => {
  // A field only beyond the first page: only the server-side sample can know it.
  const seed = new MongoClient(mongod.getUri());
  try {
    await seed
      .db('shop')
      .collection<{ _id: number; n: number; label: string; onlyInSample: boolean }>('paged')
      .insertOne({ _id: 999, n: 999, label: 'late', onlyInSample: true });
  } finally {
    await seed.close();
  }

  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  // An earlier test already sampled this collection; Refresh samples it again.
  await panel.getByRole('button', { name: 'Refresh' }).click();
  const bar = panel.getByRole('search', { name: 'Query' });
  const script = await queryEditor(bar, 'Query script');
  const suggestion = (label: string) =>
    page.locator('.suggest-widget .monaco-list-row', { hasText: label }).first();
  /** Asks for suggestions until one appears (the sample may still be on its way). */
  const expectSuggestion = async (label: string) => {
    await expect(async () => {
      await page.keyboard.press('Control+Space');
      await expect(suggestion(label)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
  };

  await typeQuery(script, 'db.paged.find({ only');
  await expectSuggestion('onlyInSample');
  await page.keyboard.press('Escape');

  // A field, then a helper, accepted from the list.
  await typeQuery(script, 'db.paged.find({ la');
  await expectSuggestion('label');
  await page.keyboard.press('Enter');
  await page.keyboard.type(': ISO');
  await expectSuggestion('ISODate');
  await page.keyboard.press('Enter');
  await page.keyboard.type('2024-01-01');
  await expect
    .poll(() => editorText(script))
    // Typing { closed the brace at once, so } follows the cursor with no space.
    .toBe('db.paged.find({ label: ISODate("2024-01-01")})');

  // Operators inside a field's document, and the chain's methods after find(…).
  await typeQuery(script, 'db.paged.find({ n: { $g');
  await expectSuggestion('$gte');
  await page.keyboard.press('Escape');
  await typeQuery(script, 'db.paged.find({}).');
  await expectSuggestion('limit');
  await page.keyboard.press('Escape');

  await bar.getByRole('button', { name: 'Reset' }).click();
});

test('helps write script methods: suggestions, argument hints, hover help and warnings', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  const script = await queryEditor(bar, 'Query script');
  const suggestion = (label: string) =>
    page.locator('.suggest-widget .monaco-list-row', { hasText: label }).first();
  const expectSuggestion = async (label: string) => {
    await expect(async () => {
      await page.keyboard.press('Control+Space');
      await expect(suggestion(label)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
  };

  // Methods of the database after db., and of the collection after its name.
  await typeQuery(script, 'db.getU');
  await expectSuggestion('getUser');
  await page.keyboard.press('Escape');
  await typeQuery(script, 'db.paged.countD');
  await expectSuggestion('countDocuments');
  await page.keyboard.press('Enter');
  await expect.poll(() => editorText(script)).toBe('db.paged.countDocuments({  })');

  // An option's name, and a read preference with the method's signature above.
  await typeQuery(script, 'db.paged.find({}, {}, { maxT');
  await expectSuggestion('maxTimeMS');
  await page.keyboard.press('Escape');
  await typeQuery(script, 'db.paged.find().readPref(');
  await expect(page.locator('.parameter-hints-widget')).toContainText('readPref(mode, tagSets?)');
  await expectSuggestion('secondaryPreferred');
  await page.keyboard.press('Escape');

  // Inside an update, its operators; inside $set, the fields it changes.
  await typeQuery(script, 'db.paged.updateOne({}, { $s');
  await expectSuggestion('$setOnInsert');
  await page.keyboard.press('Escape');
  await typeQuery(script, 'db.paged.updateOne({}, { $set: { la');
  await expectSuggestion('label');
  await page.keyboard.press('Escape');

  // A deprecated method runs, but is struck through and explained on hover.
  await typeQuery(script, 'db.paged.count({})');
  const deprecated = script.locator('.squiggly-inline-deprecated');
  await expect(deprecated).toBeVisible();
  await expect(script.locator('.squiggly-error')).toHaveCount(0);
  // Hover help opened from the keyboard (Ctrl/Cmd+K Ctrl/Cmd+I) with the cursor in `count`,
  // not the mouse: no reliance on where the pointer lands. Monaco may keep an empty hover
  // element around, so the hover is found by its text.
  await expect(script.locator('.monaco-editor.focused')).toBeVisible();
  await page.keyboard.press('Home');
  for (let i = 0; i < 11; i += 1) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ControlOrMeta+K');
  await page.keyboard.press('ControlOrMeta+I');
  const hover = page.locator('.monaco-hover', { hasText: 'count(filter?, options?)' });
  await expect(hover).toBeVisible();
  await expect(hover).toContainText('countDocuments');
  await page.keyboard.press('Escape');

  await bar.getByRole('button', { name: 'Reset' }).click();
});

test('runs queries on other collections of the database, each in a named tab', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const range = panel.getByTestId('page-range');
  const bar = panel.getByRole('search', { name: 'Query' });
  const script = await queryEditor(bar, 'Query script');
  const results = panel.getByRole('tablist', { name: 'Results' });

  await typeQuery(script, 'db.orders.find({})\ndb.paged.find({ n: { $lt: 2 } })');
  await bar.getByRole('button', { name: 'Run All' }).click();
  await expect(results.getByTestId('result-label')).toHaveText([
    'orders.find({})',
    'paged.find({ n: { $lt: 2 } })',
  ]);
  // The first tab shows the orders collection, though this is the paged tab.
  await expect(range).not.toHaveText('1–2 of 2');
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('shop.paged');

  // Hovering a tab shows its whole query.
  const pagedResult = results.getByRole('tab', { name: /paged\.find/ });
  await expect(pagedResult).toHaveAttribute('title', 'db.paged.find({ n: { $lt: 2 } })');
  await pagedResult.click();
  await expect(range).toHaveText('1–2 of 2');

  // Closing a tab shows its neighbour; the last one cannot be closed.
  await results.getByRole('button', { name: 'Close orders.find({})' }).click();
  await expect(results.getByTestId('result-label')).toHaveText(['paged.find({ n: { $lt: 2 } })']);
  await expect(results.getByRole('button', { name: /^Close/ })).toHaveCount(0);
  await expect(range).toHaveText('1–2 of 2');

  // Fields mode edits only the tab's own collection: a script on another one stays in Script.
  await typeQuery(script, 'db.orders.find({})');
  const modes = bar.getByRole('group', { name: 'Query editor' });
  await modes.getByRole('button', { name: 'Fields' }).click();
  await expect(bar.getByRole('alert')).toHaveCount(0);
  await queryEditor(bar, 'Filter');
  await modes.getByRole('button', { name: 'Script' }).click();
  await expect
    .poll(async () => editorText(await queryEditor(bar, 'Query script')))
    .toBe('db.orders.find({})');

  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(results).toHaveCount(0);
});

test('runs counts, findOne and distinct from a script, each in a view that fits', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  const script = await queryEditor(bar, 'Query script');
  const results = panel.getByRole('tablist', { name: 'Results' });
  // Selected with the keyboard: four tabs may not fit the strip, whatever the window's width.
  const show = async (name: RegExp) => {
    const tab = results.getByRole('tab', { name });
    await tab.focus();
    await expect(tab).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  };

  await typeQuery(
    script,
    [
      'db.paged.countDocuments({ n: { $lt: 10 } })',
      'db.paged.findOne({ n: 3 }, { _id: 0, label: 1 })',
      'db.orders.distinct("total")',
      'db.paged.count({ n: { $lt: 10 } })',
    ].join('\n'),
  );
  await bar.getByRole('button', { name: 'Run All' }).click();
  await expect(results.getByTestId('result-status')).toHaveText(['1', '1', '2', '1']);

  // A count is one value, with its type.
  await expect(panel.getByTestId('script-value')).toHaveText('10');
  await expect(panel.getByText('Int32', { exact: true })).toBeVisible();

  // findOne shows its document in the document views.
  await show(/findOne/);
  await expect(panel.getByTestId('script-result-summary')).toHaveText('One document');
  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(panel.getByTestId('json-view')).toContainText('"label": "item 3"');

  // distinct lists its values, read from another collection of the database.
  await show(/distinct/);
  await expect(panel.getByTestId('script-result-summary')).toHaveText('2 values');
  await expect(panel.getByTestId('values-view')).toContainText('500');

  // The deprecated count runs as countDocuments, and says so.
  await show(/paged\.count\(/);
  await expect(panel.getByTestId('script-value')).toHaveText('10');
  await expect(panel.getByRole('status').filter({ hasText: 'count is deprecated' })).toBeVisible();

  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(results).toHaveCount(0);
});

test('pages a find with cursor options, and counts a chain ending in size()', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const range = panel.getByTestId('page-range');
  const bar = panel.getByRole('search', { name: 'Query' });
  const script = await queryEditor(bar, 'Query script');
  const results = panel.getByRole('tablist', { name: 'Results' });

  // Options Fields mode has no place for still page, sort and count like any find.
  await typeQuery(
    script,
    'db.paged.find({ n: { $lt: 10 } }, { label: 1 }).hint({ _id: 1 }).comment("e2e").limit(4)',
  );
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(range).toHaveText('1–4 of 4');
  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(panel.getByTestId('json-view')).toContainText('"label": "item 3"');

  // Fields mode cannot hold a hint, so the script keeps it, untouched, across a switch.
  const modes = bar.getByRole('group', { name: 'Query editor' });
  await modes.getByRole('button', { name: 'Fields' }).click();
  await expect(bar.getByRole('alert')).toHaveCount(0);
  await queryEditor(bar, 'Filter');
  await modes.getByRole('button', { name: 'Script' }).click();
  // Monaco wraps a long line wherever the window is narrow, so compare without whitespace.
  await expect
    .poll(async () => (await editorText(await queryEditor(bar, 'Query script'))).replace(/\s/g, ''))
    .toContain('.hint({_id:1}).comment("e2e").limit(4)');

  // count() ignores the chain's skip and limit; size() applies them.
  await typeQuery(
    script,
    'db.paged.find({ n: { $lt: 10 } }).limit(4).count()\ndb.paged.find({ n: { $lt: 10 } }).limit(4).size()',
  );
  await bar.getByRole('button', { name: 'Run All' }).click();
  await expect(results.getByTestId('result-status')).toHaveText(['1', '1']);
  await expect(panel.getByTestId('script-value')).toHaveText('10');
  // Labels are shortened, so the tab is found by its place.
  const size = results.getByRole('tab').nth(1);
  await expect(size).toHaveAttribute('title', /size\(\)$/);
  await size.focus();
  await expect(size).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel.getByTestId('script-value')).toHaveText('4');

  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(results).toHaveCount(0);
});

test('runs aggregate from a script, and writes only through the confirm dialog', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  const script = await queryEditor(bar, 'Query script');
  const results = panel.getByRole('tablist', { name: 'Results' });
  const range = panel.getByTestId('pipeline-range');

  // A pipeline's output pages like Milestone 6's results, read-only.
  await typeQuery(
    script,
    'db.paged.aggregate([{ $match: { n: { $lt: 30 } } }, { $sort: { n: -1 } }, { $project: { _id: 0, n: 1 } }])',
  );
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await panel.getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(range).toHaveText(/^1–\d+ of 30$/);
  // Relaxed or canonical, as an earlier test left the JSON view.
  await expect(panel.getByTestId('json-view')).toContainText(/"n": (29|\{ "\$numberInt": "29" \})/);
  // No edit actions on a pipeline's output.
  await expect(panel.getByRole('button', { name: /^Bulk/ })).toHaveCount(0);

  // db.aggregate runs on the database itself.
  await typeQuery(script, 'db.aggregate([{ $documents: [{ a: 1 }, { a: 2 }] }])');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(range).toHaveText('1–2 of 2');

  // A pipeline that writes asks first, through Milestone 6's dialog.
  await typeQuery(
    script,
    'db.paged.aggregate([{ $match: { n: { $lt: 3 } } }, { $out: "script_copy" }])',
  );
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Run a pipeline that writes' });
  await expect(dialog).toContainText('$out writes a new collection, script_copy.');
  await expect(dialog).toContainText('The pipeline outputs 3 documents.');
  await dialog.getByRole('button', { name: 'Write to script_copy' }).click();
  await expect(dialog).toContainText('Done. script_copy now holds 3 documents.');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);

  const seed = new MongoClient(mongod.getUri());
  try {
    const written = seed.db('shop').collection('script_copy');
    expect(await written.countDocuments()).toBe(3);
    await written.drop();
  } finally {
    await seed.close();
  }
  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(results).toHaveCount(0);
});

test('writes from a script only after a preview, and shows what the write did', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  const script = await queryEditor(bar, 'Query script');
  const results = panel.getByRole('tablist', { name: 'Results' });
  const dialog = page.getByRole('dialog', { name: 'Run this write?' });
  const seed = new MongoClient(mongod.getUri());
  const scribbles = seed.db('shop').collection('scribbles');

  try {
    // Cancelled: nothing is written.
    await typeQuery(script, 'db.scribbles.insertOne({ _id: 0 })');
    await bar.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(dialog).toContainText('Inserts one document.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await scribbles.countDocuments()).toBe(0);

    // Confirmed: it runs, and its summary opens as a result tab.
    await typeQuery(script, 'db.scribbles.insertMany([{ _id: 1, a: "x" }, { _id: 2, a: "y" }])');
    await bar.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(dialog).toContainText('Writes to scribbles.');
    await expect(dialog).toContainText('Inserts 2 documents.');
    await expect(dialog).toContainText('This cannot be undone.');
    await dialog.getByRole('button', { name: 'Run insertMany' }).click();
    await expect(dialog).toHaveCount(0);
    const summary = panel.getByTestId('write-summary');
    await expect(summary).toContainText('insertMany on scribbles is done.');
    await expect(summary.getByTestId('written-inserted')).toHaveText('2');
    await expect(results.getByTestId('result-status')).toHaveText('✓');
    expect(await scribbles.countDocuments()).toBe(2);

    // A change to every document is confirmed by typing the collection's name.
    await typeQuery(script, 'db.scribbles.updateMany({}, { $set: { b: 1 } })');
    await bar.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(dialog).toContainText('The filter matches 2 documents.');
    const confirmRun = dialog.getByRole('button', { name: 'Run updateMany' });
    await expect(confirmRun).toBeDisabled();
    await dialog.getByLabel('Type the collection name, scribbles, to confirm').fill('scribbles');
    await confirmRun.click();
    await expect(summary.getByTestId('written-matched')).toHaveText('2');
    await expect(summary.getByTestId('written-modified')).toHaveText('2');
    expect(await scribbles.countDocuments({ b: 1 })).toBe(2);

    // A write to one document needs a click.
    await typeQuery(script, 'db.scribbles.deleteOne({ _id: 1 })');
    await bar.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(dialog).toContainText('only the first is changed');
    await dialog.getByRole('button', { name: 'Run deleteOne' }).click();
    await expect(summary.getByTestId('written-deleted')).toHaveText('1');
    expect(await scribbles.countDocuments()).toBe(1);

    // findOneAnd… shows the document it returned.
    await typeQuery(
      script,
      'db.scribbles.findOneAndUpdate({ _id: 2 }, { $set: { c: 1 } }, { returnDocument: "after" })',
    );
    await bar.getByRole('button', { name: 'Run', exact: true }).click();
    await dialog.getByRole('button', { name: 'Run findOneAndUpdate' }).click();
    await expect(summary.getByTestId('written-document')).toContainText(
      'The document after the change:',
    );
    await expect(summary.getByTestId('written-document')).toContainText('c: 1');

    // A bulkWrite lists its operations by kind.
    await typeQuery(
      script,
      'db.scribbles.bulkWrite([{ insertOne: { document: { _id: 10 } } }, { insertOne: { document: { _id: 11 } } }, { deleteOne: { filter: { _id: 10 } } }])',
    );
    await bar.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(dialog).toContainText('2 insertOne operations.');
    await expect(dialog).toContainText('One deleteOne operation.');
    await dialog.getByRole('button', { name: 'Run bulkWrite' }).click();
    await expect(summary.getByTestId('written-inserted')).toHaveText('2');
    await expect(summary.getByTestId('written-deleted')).toHaveText('1');

    // Index writes say which index changed.
    await typeQuery(script, 'db.scribbles.createIndex({ a: 1 })');
    await bar.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(dialog).toContainText('Builds the index a_1.');
    await dialog.getByRole('button', { name: 'Run createIndex' }).click();
    await expect(summary.getByTestId('written-indexes')).toHaveText('Index a_1: created.');
    await typeQuery(script, 'db.scribbles.dropIndex({ a: 1 })');
    await bar.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(dialog).toContainText('Drops the index a_1.');
    await dialog.getByRole('button', { name: 'Run dropIndex' }).click();
    await expect(summary.getByTestId('written-indexes')).toHaveText('Index a_1: dropped.');

    // Dropping a collection needs its name typed.
    await typeQuery(script, 'db.scribbles.drop()');
    await bar.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(dialog).toContainText('Drops the collection scribbles');
    const confirmDrop = dialog.getByRole('button', { name: 'Run drop' });
    await expect(confirmDrop).toBeDisabled();
    await dialog.getByLabel('Type the collection name, scribbles, to confirm').fill('scribbles');
    await confirmDrop.click();
    await expect(summary.getByTestId('written-objects')).toHaveText(
      'The collection scribbles was dropped.',
    );
    expect(await seed.db('shop').listCollections({ name: 'scribbles' }).toArray()).toEqual([]);

    // A write runs on its own.
    await typeQuery(script, 'db.scribbles.find({})\ndb.scribbles.insertOne({ _id: 3 })');
    await bar.getByRole('button', { name: 'Run All' }).click();
    await expect(panel.getByText(/A write runs on its own/)).toBeVisible();
    await expect(dialog).toHaveCount(0);
  } finally {
    await scribbles.drop().catch(() => undefined);
    await seed.close();
  }
  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(results).toHaveCount(0);
});

test('shows collection and database information, and runs only read-only commands', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  const script = await queryEditor(bar, 'Query script');
  const results = panel.getByRole('tablist', { name: 'Results' });
  const summary = panel.getByTestId('script-result-summary');
  const show = async (index: number) => {
    const tab = results.getByRole('tab').nth(index);
    await tab.focus();
    await expect(tab).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  };

  await typeQuery(
    script,
    [
      'db.paged.getIndexes()',
      'db.paged.isCapped()',
      'db.getCollectionNames()',
      'db.runCommand({ ping: 1 })',
    ].join('\n'),
  );
  await bar.getByRole('button', { name: 'Run All' }).click();
  await expect(results.getByRole('tab')).toHaveCount(4);

  // The indexes are documents.
  await expect(summary).toHaveText('1 documents');
  // isCapped is one value, a Boolean.
  await show(1);
  await expect(panel.getByTestId('script-value')).toHaveText('false');
  await expect(panel.getByText('Boolean', { exact: true })).toBeVisible();
  // The collection names are a list of values.
  await show(2);
  await expect(panel.getByTestId('values-view')).toContainText('"paged"');
  // A command's reply is one document.
  await show(3);
  await expect(summary).toHaveText('One document');

  // A command off the allowlist is refused and pointed to the Shell; nothing is dropped.
  await typeQuery(script, 'db.runCommand({ drop: "paged" })');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('Run other commands in the Shell.');
  // A statement on the database is named as one.
  await expect(results.getByTestId('result-label')).toHaveText([
    'db.runCommand({ drop: "paged" })',
  ]);

  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(results).toHaveCount(0);
  // The collection is still there, documents and all.
  await expect(panel.getByTestId('page-range')).toHaveText(/^1–25 of about 12\d$/);
});

test('explains a query in a plan view, with the raw output a click away', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  const script = await queryEditor(bar, 'Query script');
  const results = panel.getByRole('tablist', { name: 'Results' });
  const view = panel.getByTestId('explain-view');

  await typeQuery(script, 'db.paged.find({ n: 5 }).explain("executionStats")');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(view).toContainText('Query plan with execution statistics');
  await expect(view.getByTestId('explain-totals')).toContainText('Returned1');
  // No index on n: the plan reads every document, and says so.
  await expect(view.getByTestId('plan-stage').filter({ hasText: 'COLLSCAN' })).toBeVisible();
  await expect(view.getByRole('status')).toContainText('reads every document');

  // The raw output is the server's whole answer.
  await view.getByRole('button', { name: 'Raw' }).click();
  await expect(view).toContainText('queryPlanner');
  await view.getByRole('button', { name: 'Plan' }).click();

  // A pipeline's stages after the query are listed too.
  await typeQuery(
    script,
    'db.paged.aggregate([{ $group: { _id: null, n: { $sum: 1 } } }]).explain("executionStats")',
  );
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(view.getByTestId('plan-stage').first()).toBeVisible();

  // The graph is walked by the keyboard, and the details follow the focus.
  const stages = view.getByRole('tree', { name: 'Winning plan' }).getByRole('treeitem');
  const details = view.getByTestId('explain-stage-details').getByRole('heading');
  const top = (await stages.first().getByTestId('plan-stage').textContent()) ?? '';
  await stages.first().focus();
  await expect(stages.first()).toBeFocused();
  await expect(details).toHaveText(top);
  await page.keyboard.press('ArrowDown');
  await expect(stages.nth(1)).toBeFocused();
  await expect(stages.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(details).not.toHaveText(top);
  await page.keyboard.press('ArrowUp');
  await expect(stages.first()).toBeFocused();
  await expect(details).toHaveText(top);

  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(results).toHaveCount(0);
});

test('explains from Fields mode by the keyboard, compares two plans, and explains a pipeline', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const bar = panel.getByRole('search', { name: 'Query' });
  const modes = bar.getByRole('group', { name: 'Query editor' });
  const results = panel.getByRole('tablist', { name: 'Results' });
  const view = panel.getByTestId('explain-view');

  // Fields mode, by the keyboard: the find and its plan open side by side.
  await modes.getByRole('button', { name: 'Fields' }).click();
  const filter = await queryEditor(bar, 'Filter');
  await typeQuery(filter, '{ n: 5 }');
  await page.keyboard.press('ControlOrMeta+Shift+E');
  await expect(results.getByRole('tab')).toHaveCount(2);
  await expect(view).toContainText('Query plan with execution statistics');
  await expect(view.getByTestId('explain-finding').first()).toContainText('reads every document');
  // The find is a click away.
  await results.getByRole('tab').first().click();
  await expect(panel.getByTestId('page-range')).toHaveText('1–1 of 1');

  // Script mode: the same find explained twice, then compared.
  await modes.getByRole('button', { name: 'Script' }).click();
  const script = await queryEditor(bar, 'Query script');
  await typeQuery(script, 'db.paged.find({ n: 5 })');
  await page.keyboard.press('ControlOrMeta+Shift+E');
  await expect(view).toBeVisible();
  await script.click();
  await page.keyboard.press('ControlOrMeta+Shift+E');
  const compareWith = view.getByLabel('Compare with');
  await compareWith.selectOption({ index: 1 });
  const compared = view.getByTestId('explain-compare');
  await expect(compared).toContainText('Documents examined');
  await expect(compared).toContainText('Both plans have the same stages.');
  await compareWith.selectOption({ index: 0 });
  await expect(compared).toBeHidden();

  // Only a find or an aggregate takes .explain(); anything else says how.
  await typeQuery(script, 'db.paged.countDocuments({})');
  await bar.getByRole('button', { name: 'Explain' }).click();
  await expect(bar).toContainText('Only a find or an aggregate can be explained from here.');
  await bar.getByRole('button', { name: 'Reset' }).click();
  await expect(results).toHaveCount(0);

  // The Aggregation section explains the whole pipeline where its results show.
  await panel.getByRole('tab', { name: 'Aggregation' }).click();
  const pipelineModes = panel.getByRole('group', { name: 'Pipeline editor' });
  await pipelineModes.getByRole('button', { name: 'Raw' }).click();
  const raw = await queryEditor(panel, 'Pipeline');
  await typeQuery(raw, '[{ $match: { n: { $lt: 3 } } }, { $sort: { label: 1 } }]');
  await panel.getByRole('button', { name: 'Explain' }).click();
  const planned = panel.getByRole('region', { name: 'Plan of the pipeline' });
  await expect(planned.getByTestId('explain-view')).toBeVisible();
  await expect(planned.getByTestId('explain-finding').first()).toBeVisible();
  await planned.getByRole('button', { name: 'Close plan' }).click();
  await expect(planned).toBeHidden();

  // Leave the section as later tests expect it: an empty builder, on Documents.
  await typeQuery(raw, '[]');
  await pipelineModes.getByRole('button', { name: 'Builder' }).click();
  await expect(panel.getByText('No stages yet.')).toBeVisible();
  await panel.getByRole('tab', { name: 'Documents' }).click();
});

test('keeps a history of queries run, and saved queries, per collection', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const range = panel.getByTestId('page-range');
  const bar = panel.getByRole('search', { name: 'Query' });
  const modes = bar.getByRole('group', { name: 'Query editor' });
  await modes.getByRole('button', { name: 'Fields' }).click();
  const filter = await queryEditor(bar, 'Filter');

  // A query that ran is at the top of the collection's history.
  await typeQuery(filter, '{ n: { $lt: 3 } }');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(range).toHaveText('1–3 of 3');
  await bar.getByRole('button', { name: 'History' }).click();
  const history = page.getByRole('dialog', { name: 'History' });
  const entries = history.getByRole('list', { name: 'History' }).getByRole('listitem');
  await expect(entries.first()).toContainText('db.paged.find({ n: { $lt: 3 } })');
  // The script run by the previous test is there too.
  await expect(history).toContainText('db.paged.find({ n: { $lt: 2 } })');

  // Picking an entry puts it in the editor without running it.
  await page.keyboard.press('Escape');
  await typeQuery(filter, '{}');
  await bar.getByRole('button', { name: 'History' }).click();
  await entries.first().getByRole('button').first().click();
  await expect(history).toBeHidden();
  await expect.poll(() => editorText(filter)).toBe('{ n: { $lt: 3 } }');
  await expect(range).toHaveText('1–3 of 3');

  // Save it under a name.
  await bar.getByRole('button', { name: 'Save', exact: true }).click();
  const saveDialog = page.getByRole('dialog', { name: 'Save query' });
  await saveDialog.getByLabel('Name').fill('Small n');
  await saveDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saveDialog).toBeHidden();

  // In Script mode, a saved query is added to the script, with the cursor on it.
  await modes.getByRole('button', { name: 'Script' }).click();
  const script = await queryEditor(bar, 'Query script');
  await typeQuery(script, '');
  await bar.getByRole('button', { name: 'Saved' }).click();
  const saved = page.getByRole('dialog', { name: 'Saved' });
  await expect(saved.getByRole('listitem')).toHaveCount(1);
  await saved.getByRole('button', { name: /^Small n/ }).click();
  await expect.poll(() => editorText(script)).toBe('db.paged.find({ n: { $lt: 3 } })');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(panel.getByRole('tablist', { name: 'Results' })).toContainText(
    'paged.find({ n: { $lt: 3 } })',
  );
  await expect(range).toHaveText('1–3 of 3');

  // In Script mode, Save keeps the whole script, every query in it.
  const both = 'db.paged.find({ n: 1 })\ndb.orders.find({})';
  await typeQuery(script, both);
  await bar.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saveDialog.locator('pre')).toHaveText(both);
  await saveDialog.getByLabel('Name').fill('Both');
  await saveDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saveDialog).toBeHidden();
  await typeQuery(script, '');
  await bar.getByRole('button', { name: 'Saved' }).click();
  await saved.getByRole('button', { name: /^Both/ }).click();
  await expect.poll(() => editorText(script)).toBe(both);
  await bar.getByRole('button', { name: 'Run All' }).click();
  await expect(
    panel.getByRole('tablist', { name: 'Results' }).getByTestId('result-label'),
  ).toHaveText(['paged.find({ n: 1 })', 'orders.find({})']);

  // Saved queries and history entries can be deleted.
  await bar.getByRole('button', { name: 'Saved' }).click();
  await saved.getByRole('button', { name: 'Delete saved query Both' }).click();
  await saved.getByRole('button', { name: 'Delete saved query Small n' }).click();
  await expect(saved).toContainText('No saved queries yet.');
  await page.keyboard.press('Escape');
  await bar.getByRole('button', { name: 'History' }).click();
  await history.getByRole('button', { name: 'Clear history' }).click();
  await history.getByRole('button', { name: 'Clear all?' }).click();
  await expect(history).toContainText('Queries you run on this collection appear here.');
  await page.keyboard.press('Escape');

  await bar.getByRole('button', { name: 'Reset' }).click();
});

/** Makes main's Save dialog answer with this path (or a cancel), as a user would. */
async function answerSaveDialog(path: string | null): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    const answer =
      filePath === null ? { canceled: true, filePath: '' } : { canceled: false, filePath };
    dialog.showSaveDialog = () => Promise.resolve(answer);
  }, path);
}

test('exports the documents a query selects to JSON and CSV files', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  const range = panel.getByTestId('page-range');
  const bar = panel.getByRole('search', { name: 'Query' });
  await bar
    .getByRole('group', { name: 'Query editor' })
    .getByRole('button', { name: 'Fields' })
    .click();
  const filter = await queryEditor(bar, 'Filter');
  await typeQuery(filter, '{ n: { $lt: 3 }, label: { $exists: true } }');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(range).toHaveText('1–3 of 3');

  const dir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-export-'));
  try {
    // JSON, relaxed.
    const jsonFile = join(dir, 'small.json');
    await answerSaveDialog(jsonFile);
    await panel.getByRole('button', { name: 'Export…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Export documents' });
    await expect(dialog).toContainText('the query selects');
    await dialog.getByText('Relaxed', { exact: true }).click();
    await dialog.getByRole('button', { name: 'Export…' }).click();
    await expect(dialog.getByRole('status')).toHaveText(`Exported 3 documents to ${jsonFile}`);
    const documents = JSON.parse(readFileSync(jsonFile, 'utf8')) as { n: number; label: string }[];
    expect(documents.map(({ n, label }) => [n, label])).toEqual([
      [0, 'item 0'],
      [1, 'item 1'],
      [2, 'item 2'],
    ]);
    await expect(dialog).toContainText('number types are lost');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    // JSON, extended: every type kept, plain where it can be.
    const extendedFile = join(dir, 'extended.json');
    await answerSaveDialog(extendedFile);
    await panel.getByRole('button', { name: 'Export…' }).click();
    await dialog.getByText('Extended', { exact: true }).click();
    await expect(dialog).toContainText('Keeps every BSON type exactly');
    await dialog.getByRole('button', { name: 'Export…' }).click();
    await expect(dialog.getByRole('status')).toHaveText(`Exported 3 documents to ${extendedFile}`);
    expect(readFileSync(extendedFile, 'utf8')).toContain('{"_id":0,"n":0,"label":"item 0"}');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    // CSV; closing the Save dialog exports nothing.
    await panel.getByRole('button', { name: 'Export…' }).click();
    await dialog.getByText('CSV', { exact: true }).click();
    await expect(dialog.getByLabel('Protect against spreadsheet formulas')).toBeChecked();
    await answerSaveDialog(null);
    await dialog.getByRole('button', { name: 'Export…' }).click();
    await expect(dialog.getByRole('button', { name: 'Export…' })).toBeEnabled();
    const csvFile = join(dir, 'small.csv');
    await answerSaveDialog(csvFile);
    await dialog.getByRole('button', { name: 'Export…' }).click();
    await expect(dialog.getByRole('status')).toHaveText(`Exported 3 documents to ${csvFile}`);
    const [header, ...rows] = readFileSync(csvFile, 'utf8').trimEnd().split('\r\n');
    expect(header?.split(',')).toEqual(expect.arrayContaining(['_id', 'n', 'label']));
    expect(rows).toHaveLength(3);
    await dialog.getByRole('button', { name: 'Close' }).click();

    // BSON: the server's bytes, through a real data host.
    const bsonFile = join(dir, 'small.bson');
    await answerSaveDialog(bsonFile);
    await panel.getByRole('button', { name: 'Export…' }).click();
    await dialog.getByText('BSON', { exact: true }).click();
    await expect(dialog).toContainText('byte for byte');
    await dialog.getByRole('button', { name: 'Export…' }).click();
    await expect(dialog.getByRole('status')).toHaveText(`Exported 3 documents to ${bsonFile}`);
    const bson = readFileSync(bsonFile);
    expect(BSON.deserialize(bson.subarray(0, bson.readInt32LE(0)))).toMatchObject({ n: 0 });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    // Fields renamed and skipped, by keyboard.
    const mappedFile = join(dir, 'mapped.json');
    await answerSaveDialog(mappedFile);
    await panel.getByRole('button', { name: 'Export…' }).click();
    await dialog.getByText('JSON', { exact: true }).click();
    const choose = dialog.getByRole('button', { name: 'Choose fields…' });
    await choose.focus();
    await expect(choose).toBeFocused();
    await page.keyboard.press('Enter');
    const rename = dialog.getByLabel('New name for label');
    await expect(rename).toBeVisible();
    await rename.fill('title');
    const skip = dialog.getByRole('checkbox', { name: 'n', exact: true });
    await skip.focus();
    await expect(skip).toBeFocused();
    await page.keyboard.press('Space');
    await expect(skip).not.toBeChecked();
    await rename.fill('');
    await expect(dialog.getByRole('alert')).toContainText('not valid');
    await expect(dialog.getByRole('button', { name: 'Export…' })).toBeDisabled();
    await rename.fill('title');
    await dialog.getByRole('button', { name: 'Export…' }).click();
    await expect(dialog.getByRole('status')).toHaveText(`Exported 3 documents to ${mappedFile}`);
    const mapped = JSON.parse(readFileSync(mappedFile, 'utf8')) as Record<string, unknown>[];
    expect(mapped[0]).toMatchObject({ title: 'item 0' });
    expect(mapped[0]).not.toHaveProperty('n');
    expect(mapped[0]).not.toHaveProperty('label');
    await dialog.getByRole('button', { name: 'Close' }).click();

    expect(readdirSync(dir).sort()).toEqual([
      'extended.json',
      'mapped.json',
      'small.bson',
      'small.csv',
      'small.json',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  await bar.getByRole('button', { name: 'Reset' }).click();
});

test('builds a pipeline stage by stage, with a live preview of each stage', async () => {
  const page = await app.firstWindow();
  const tree = page.getByRole('tree', { name: 'Connections' });
  const panel = page.getByRole('tabpanel');

  // The context menu opens the collection on its pipeline.
  await tree.getByRole('treeitem', { name: 'paged' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open aggregation' }).click();
  await expect(panel.getByRole('tab', { name: 'Aggregation' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(panel.getByText('No stages yet.')).toBeVisible();

  const stages = panel.getByTestId('pipeline-stage');
  const status = (index: number) => stages.nth(index).getByTestId('stage-preview-status');
  const operator = (number: number) =>
    panel.getByRole('combobox', { name: `Stage ${number} operator` });
  // Previews follow the tab's JSON mode, which an earlier test may have made canonical.
  const totalOf3 = /"total": (?:3(?!\d)|\{ "\$numberInt": "3" \})/;

  // A new stage takes focus on its operator, and starts as $match.
  await panel.getByRole('button', { name: 'Add stage' }).click();
  await expect(operator(1)).toBeFocused();
  await expect(operator(1)).toHaveValue('$match');
  const match = await queryEditor(panel, 'Stage 1 ($match)');
  await typeQuery(match, '{ n: { $lt: 3 } }');
  await expect(status(0)).toHaveText('All 3 documents that come out of this stage.');
  await expect(stages.nth(0).getByTestId('stage-preview')).toContainText('"label": "item 2"');

  // A second stage, switched to $group, previews the pipeline up to it.
  await panel.getByRole('button', { name: 'Add stage' }).click();
  await operator(2).selectOption('$group');
  const group = await queryEditor(panel, 'Stage 2 ($group)');
  await expect.poll(() => editorText(group)).toBe('{ _id: null }');
  await typeQuery(group, '{ _id: null, total: { $sum: "$n" } }');
  await expect(status(1)).toHaveText('The one document that comes out of this stage.');
  await expect(stages.nth(1).getByTestId('stage-preview')).toContainText(totalOf3);

  // A syntax error is marked, and the stages after it wait for it.
  await typeQuery(match, '{ n: ');
  await expect(match.locator('.squiggly-error')).toBeVisible();
  await expect(status(0)).toHaveText('Fix this stage to see its preview.');
  await expect(status(1)).toHaveText('Fix the stage before to see this preview.');

  // A stage the server refuses shows the server's explanation.
  await typeQuery(match, '{ $gtt: 1 }');
  await expect(status(0)).toContainText('The server refused this query');
  await expect(status(0)).toContainText('$gtt');

  // A stage that is off is left out of the stages after it.
  await typeQuery(match, '{ n: { $lt: 3 } }');
  await expect(status(1)).toHaveText('The one document that comes out of this stage.');
  await stages.nth(0).getByText('On', { exact: true }).click();
  await expect(status(0)).toHaveText('Off: this stage is left out of the pipeline.');
  // Every document is summed now, not just n < 3.
  await expect(stages.nth(1).getByTestId('stage-preview')).not.toContainText(totalOf3);
  await stages.nth(0).getByText('On', { exact: true }).click();
  await expect(stages.nth(1).getByTestId('stage-preview')).toContainText(totalOf3);

  // Alt+Up moves a stage from its controls.
  await operator(2).focus();
  await expect(operator(2)).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(operator(1)).toHaveValue('$group');
  await expect(operator(2)).toHaveValue('$match');

  // Field paths complete in "$…" strings, from the collection's fields.
  const moved = await queryEditor(panel, 'Stage 1 ($group)');
  await typeQuery(moved, '{ _id: "$la');
  await expect(async () => {
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row', { hasText: 'label' }).first(),
    ).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await page.keyboard.press('Escape');

  // Removing every stage leaves the empty pipeline.
  await panel.getByRole('button', { name: 'Remove Stage 2' }).click();
  await panel.getByRole('button', { name: 'Remove Stage 1' }).click();
  await expect(panel.getByText('No stages yet.')).toBeVisible();
  await panel.getByRole('tab', { name: 'Documents' }).click();
});

test('edits a pipeline as raw text, and switches back to the builder', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('tab', { name: 'Aggregation' }).click();
  const modes = panel.getByRole('group', { name: 'Pipeline editor' });
  const stages = panel.getByTestId('pipeline-stage');

  // Two stages, the second off.
  await panel.getByRole('button', { name: 'Add stage' }).click();
  await typeQuery(await queryEditor(panel, 'Stage 1 ($match)'), '{ n: { $lt: 3 } }');
  await panel.getByRole('button', { name: 'Add stage' }).click();
  await panel.getByRole('combobox', { name: 'Stage 2 operator' }).selectOption('$limit');
  await stages.nth(1).getByText('On', { exact: true }).click();

  // Raw mode writes them out, the stage that is off commented out.
  await modes.getByRole('button', { name: 'Raw' }).click();
  await expect(modes.getByRole('button', { name: 'Raw' })).toHaveAttribute('aria-pressed', 'true');
  const raw = await queryEditor(panel, 'Pipeline');
  await expect
    .poll(() => editorText(raw))
    .toBe('[\n  { $match: { n: { $lt: 3 } } },\n  // { $limit: 10 },\n]');
  const status = panel.getByTestId('stage-preview-status');
  await expect(status).toHaveText('All 3 documents that come out of the pipeline.');

  // The preview follows the text.
  await typeQuery(raw, '[ { $match: { n: { $lt: 3 } } }, { $count: "small" } ]');
  await expect(status).toHaveText('The one document that comes out of the pipeline.');
  await expect(panel.getByTestId('stage-preview')).toContainText('"small"');

  // Stage operators complete where a stage starts.
  await typeQuery(raw, '[ { $gro');
  await expect(async () => {
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row', { hasText: '$group' }).first(),
    ).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await page.keyboard.press('Escape');

  // Text that does not parse cannot go to the builder.
  await expect(raw.locator('.squiggly-error')).toBeVisible();
  await modes.getByRole('button', { name: 'Builder' }).click();
  await expect(panel.getByRole('alert')).toHaveText(
    'Fix the marked text before switching to the builder.',
  );
  await expect(modes.getByRole('button', { name: 'Raw' })).toHaveAttribute('aria-pressed', 'true');

  // Commented-out stages come back as stages that are off; other comments stay in the text.
  // The editor closed the bracket already; each Enter (with suggestions closed) pushes it
  // down a line, out of the comment.
  await typeQuery(raw, '[ // small ones');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await page.keyboard.type('{ $match: { n: { $lt: 3 } } }, // { $skip: 1 },');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(raw.locator('.squiggly-error')).toHaveCount(0);
  await modes.getByRole('button', { name: 'Builder' }).click();
  await expect(
    panel.getByRole('status').filter({ hasText: 'does not show a comment' }),
  ).toBeVisible();
  await expect(stages).toHaveCount(2);
  await expect(panel.getByRole('combobox', { name: 'Stage 2 operator' })).toHaveValue('$skip');
  await expect(stages.nth(1).getByRole('checkbox', { name: 'On' })).not.toBeChecked();
  await expect(stages.nth(0).getByTestId('stage-preview-status')).toHaveText(
    'All 3 documents that come out of this stage.',
  );
  await modes.getByRole('button', { name: 'Raw' }).click();
  const rawAgain = await queryEditor(panel, 'Pipeline');
  await expect.poll(() => editorText(rawAgain)).toContain('// small ones');

  await modes.getByRole('button', { name: 'Builder' }).click();
  await panel.getByRole('button', { name: 'Remove Stage 2' }).click();
  await panel.getByRole('button', { name: 'Remove Stage 1' }).click();
  await panel.getByRole('tab', { name: 'Documents' }).click();
});

test('runs the whole pipeline, a page at a time, in each view', async () => {
  // Earlier tests add documents; count what the pipeline below outputs.
  const seed = new MongoClient(mongod.getUri());
  let total: string;
  try {
    const count = await seed
      .db('shop')
      .collection('paged')
      .countDocuments({ n: { $gte: 10 } });
    total = count.toLocaleString('en');
  } finally {
    await seed.close();
  }

  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('tab', { name: 'Aggregation' }).click();

  await panel.getByRole('button', { name: 'Add stage' }).click();
  const match = await queryEditor(panel, 'Stage 1 ($match)');
  await typeQuery(match, '{ n: { $gte: 10 } }');
  await panel.getByRole('button', { name: 'Add stage' }).click();
  await panel.getByRole('combobox', { name: 'Stage 2 operator' }).selectOption('$sort');
  const sort = await queryEditor(panel, 'Stage 2 ($sort)');
  await typeQuery(sort, '{ n: -1 }');

  // Ctrl/Cmd+Enter in a stage runs the whole pipeline.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Enter');
  const results = panel.getByRole('region', { name: 'Results' });
  const range = results.getByTestId('pipeline-range');
  await expect(range).toHaveText(`1–50 of ${total}`);
  await results.getByRole('group', { name: 'View' }).getByRole('button', { name: 'JSON' }).click();
  await expect(results).toContainText('"label": "item 119"');

  await results.getByRole('button', { name: 'Next page' }).click();
  await expect(range).toHaveText(`51–100 of ${total}`);
  await expect(results).toContainText('"label": "item 69"');
  await results.getByRole('button', { name: 'First page' }).click();
  await expect(range).toHaveText(`1–50 of ${total}`);

  // The output is read-only, and its headers do not sort it.
  await results.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Table' }).click();
  const header = results.getByRole('columnheader', { name: 'label' });
  await expect(header).toBeVisible();
  await expect(header.getByRole('button')).toHaveCount(0);
  await results.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Tree' }).click();

  // A stage that does not parse stops the run; the server's refusal is shown.
  await typeQuery(sort, '{ n: ');
  await panel.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(panel.getByRole('alert')).toHaveText(
    'Fix the marked stages before running the pipeline.',
  );
  await typeQuery(sort, '{ n: 2 }');
  await panel.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(results.getByRole('alert')).toContainText('The pipeline did not run');

  await results.getByRole('button', { name: 'Close results' }).click();
  await expect(results).toHaveCount(0);
  await panel.getByRole('button', { name: 'Remove Stage 2' }).click();
  await panel.getByRole('button', { name: 'Remove Stage 1' }).click();
  await panel.getByRole('tab', { name: 'Documents' }).click();
});

test('runs a pipeline that writes only after confirming, by name when it replaces', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('tab', { name: 'Aggregation' }).click();

  await panel.getByRole('button', { name: 'Add stage' }).click();
  await typeQuery(await queryEditor(panel, 'Stage 1 ($match)'), '{ n: { $lt: 5 } }');
  await panel.getByRole('button', { name: 'Add stage' }).click();
  await panel.getByRole('combobox', { name: 'Stage 2 operator' }).selectOption('$out');
  await typeQuery(await queryEditor(panel, 'Stage 2 ($out)'), '"paged_small"');
  // The stage's preview shows what it would write, and writes nothing.
  await expect(
    panel.getByTestId('pipeline-stage').nth(1).getByTestId('stage-preview-status'),
  ).toContainText('Previews never write.');

  // A new collection: confirmed with a click.
  await panel.getByRole('button', { name: 'Run', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Run a pipeline that writes' });
  await expect(dialog).toContainText('$out writes a new collection, paged_small.');
  await expect(dialog).toContainText('The pipeline outputs 5 documents.');
  await dialog.getByRole('button', { name: 'Write to paged_small' }).click();
  await expect(dialog).toContainText('Done. paged_small now holds 5 documents.');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);

  // Replacing it needs its name typed.
  await typeQuery(await queryEditor(panel, 'Stage 1 ($match)'), '{ n: { $lt: 2 } }');
  await panel.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(dialog).toContainText('The 5 documents it holds now are removed.');
  const write = dialog.getByRole('button', { name: 'Write to paged_small' });
  await expect(write).toBeDisabled();
  await dialog.getByLabel('Type paged_small to confirm replacing it.').fill('paged_small');
  await write.click();
  await expect(dialog).toContainText('Done. paged_small now holds 2 documents.');
  await dialog.getByRole('button', { name: 'Close' }).click();

  const seed = new MongoClient(mongod.getUri());
  try {
    const small = seed.db('shop').collection('paged_small');
    expect(await small.countDocuments()).toBe(2);
    await small.drop();
  } finally {
    await seed.close();
  }
  await panel.getByRole('button', { name: 'Remove Stage 2' }).click();
  await panel.getByRole('button', { name: 'Remove Stage 1' }).click();
  await panel.getByRole('tab', { name: 'Documents' }).click();
});

test('exports a pipeline to code, copied or saved by main', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('tab', { name: 'Aggregation' }).click();

  await panel.getByRole('button', { name: 'Add stage' }).click();
  await typeQuery(await queryEditor(panel, 'Stage 1 ($match)'), '{ n: { $lt: NumberLong(3) } }');
  await panel.getByRole('button', { name: 'Add stage' }).click();
  await panel.getByRole('combobox', { name: 'Stage 2 operator' }).selectOption('$limit');
  await panel.getByTestId('pipeline-stage').nth(1).getByText('On', { exact: true }).click();

  await panel.getByRole('button', { name: 'Export to code' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export pipeline to code' });
  const code = dialog.getByLabel('Code', { exact: true });
  const languages = dialog.getByRole('group', { name: 'Language' });
  // Types are kept, and the stage that is off is named as left out.
  await expect(code).toContainText('$match: { n: { $lt: Long.fromString("3") } }');
  await expect(code).toContainText('// Stage 2 is off in Kwerro, so it is left out.');
  await expect(code).not.toContainText('$limit');

  await languages.getByRole('button', { name: 'Python' }).click();
  await expect(languages.getByRole('button', { name: 'Python' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(code).toContainText('{"$match": {"n": {"$lt": Int64(3)}}}');
  const python = await code.textContent();

  // Main writes the same code to the clipboard.
  await dialog.getByRole('button', { name: 'Copy' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Copied to the clipboard.');
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(python);

  // And to the file picked in main's Save dialog.
  await languages.getByRole('button', { name: 'Java' }).click();
  await expect(code).toContainText('new Document("$lt", 3L)');
  const java = await code.textContent();
  const dir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-code-'));
  try {
    const file = join(dir, 'Pipeline.java');
    await answerSaveDialog(file);
    await dialog.getByRole('button', { name: 'Save…' }).click();
    await expect(dialog.getByRole('status')).toHaveText(`Saved to ${file}.`);
    expect(readFileSync(file, 'utf8')).toBe(java);
    expect(readdirSync(dir)).toEqual(['Pipeline.java']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);

  await panel.getByRole('button', { name: 'Remove Stage 2' }).click();
  await panel.getByRole('button', { name: 'Remove Stage 1' }).click();
  await panel.getByRole('tab', { name: 'Documents' }).click();
});

test('keeps a history of pipelines run, and saved pipelines, per collection', async () => {
  const page = await app.firstWindow();
  await page.getByRole('tab', { name: 'paged' }).click();
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('tab', { name: 'Aggregation' }).click();
  const modes = panel.getByRole('group', { name: 'Pipeline editor' });

  // An empty pipeline has nothing to save.
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('status').first()).toHaveText(
    'There is no pipeline to save. Add a stage first.',
  );

  // Two stages, the second off, run.
  await panel.getByRole('button', { name: 'Add stage' }).click();
  await typeQuery(await queryEditor(panel, 'Stage 1 ($match)'), '{ n: { $lt: 3 } }');
  await panel.getByRole('button', { name: 'Add stage' }).click();
  await panel.getByRole('combobox', { name: 'Stage 2 operator' }).selectOption('$limit');
  await panel.getByTestId('pipeline-stage').nth(1).getByText('On', { exact: true }).click();
  await panel.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(panel.getByTestId('pipeline-range')).toContainText('of 3');

  // It is at the top of the collection's pipeline history, the stage that is off too.
  await panel.getByRole('button', { name: 'History' }).click();
  const history = page.getByRole('dialog', { name: 'History' });
  const entries = history.getByRole('list', { name: 'History' }).getByRole('listitem');
  await expect(entries.first()).toContainText('2 stages');
  await expect(entries.first()).toContainText('$match → $limit');
  await page.keyboard.press('Escape');
  await expect(history).toBeHidden();

  // Saved under a name.
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  const saveDialog = page.getByRole('dialog', { name: 'Save pipeline' });
  await expect(saveDialog).toContainText('// { $limit: 10 },');
  await saveDialog.getByLabel('Name').fill('Small n');
  await saveDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saveDialog).toBeHidden();

  // With the stages gone, picking the history entry brings both back, without running.
  await panel.getByRole('button', { name: 'Remove Stage 2' }).click();
  await panel.getByRole('button', { name: 'Remove Stage 1' }).click();
  await panel.getByRole('button', { name: 'History' }).click();
  await entries.first().getByRole('button').first().click();
  await expect(history).toBeHidden();
  await expect(panel.getByTestId('pipeline-stage')).toHaveCount(2);
  await expect(panel.getByRole('combobox', { name: 'Stage 2 operator' })).toHaveValue('$limit');
  await expect(panel.getByRole('region', { name: 'Results' })).toHaveCount(0);

  // In raw mode, a saved pipeline comes back as the text that was saved.
  await modes.getByRole('button', { name: 'Raw' }).click();
  const raw = await queryEditor(panel, 'Pipeline');
  await typeQuery(raw, '[]');
  await panel.getByRole('button', { name: 'Saved' }).click();
  const saved = page.getByRole('dialog', { name: 'Saved' });
  await expect(saved.getByRole('listitem')).toHaveCount(1);
  await saved.getByRole('button', { name: /^Small n/ }).click();
  await expect
    .poll(() => editorText(raw))
    .toBe('[\n  { $match: { n: { $lt: 3 } } },\n  // { $limit: 10 },\n]');

  // Deleted, it is gone.
  await panel.getByRole('button', { name: 'Saved' }).click();
  await saved.getByRole('button', { name: 'Delete saved pipeline Small n' }).click();
  await expect(saved).toContainText('No saved pipelines yet.');
  await page.keyboard.press('Escape');

  await typeQuery(raw, '[]');
  await modes.getByRole('button', { name: 'Builder' }).click();
  await expect(panel.getByTestId('pipeline-stage')).toHaveCount(0);
  await panel.getByRole('tab', { name: 'Documents' }).click();
});

test('shows statistics, indexes and validation rules of a collection', async () => {
  const seed = new MongoClient(mongod.getUri());
  try {
    const db = seed.db('shop');
    await db.createCollection('members', {
      validator: { $jsonSchema: { bsonType: 'object', required: ['email'] } },
      validationAction: 'warn',
    });
    const members = db.collection('members');
    await members.insertMany([{ email: 'a@example.com', age: 30, joined: new Date() }]);
    await members.createIndex({ email: 1 }, { unique: true });
    await members.createIndex({ joined: 1 }, { expireAfterSeconds: 2_592_000 });
    await members.createIndex({ age: -1 }, { partialFilterExpression: { age: { $gt: 18 } } });
  } finally {
    await seed.close();
  }

  const page = await app.firstWindow();
  const tree = page.getByRole('tree', { name: 'Connections' });
  await page.getByRole('button', { name: 'Refresh' }).first().click();
  await tree.getByRole('treeitem', { name: 'members' }).click();
  const panel = page.getByRole('tabpanel', { name: 'members' });
  const sections = panel.getByRole('tablist', { name: 'Collection sections' });

  await sections.getByRole('tab', { name: 'Statistics' }).click();
  const stats = panel.getByTestId('stats');
  await expect(stats).toContainText('Documents1');
  await expect(stats).toContainText('Indexes4');

  await sections.getByRole('tab', { name: 'Indexes' }).click();
  const indexes = panel.getByRole('table', { name: 'Indexes' });
  await expect(indexes.getByRole('row', { name: /email_1/ })).toContainText('Unique');
  await expect(indexes.getByRole('row', { name: /joined_1/ })).toContainText(
    'Expires after 30 days',
  );
  await expect(indexes.getByRole('row', { name: /age_-1/ })).toContainText(
    'Filter: { "age": { "$gt": 18 } }',
  );

  await sections.getByRole('tab', { name: 'Validation' }).click();
  await expect(panel).toContainText('Warn: such documents are stored');
  await expect(panel.getByLabel('Rules')).toContainText('"required": [');

  // A view shows its definition instead of storage statistics.
  await tree.getByRole('treeitem', { name: 'big_orders View' }).click();
  const viewPanel = page.getByRole('tabpanel', { name: 'big_orders' });
  await viewPanel.getByRole('tab', { name: 'Statistics' }).click();
  await expect(viewPanel).toContainText('Reads from the collection “orders”');
  await expect(viewPanel.getByLabel('Pipeline')).toContainText('"$match"');
});

/** The most memory any data host has used, in KB, sampled until `work` ends. */
async function peakDataHostMemory(work: () => Promise<void>): Promise<number> {
  let peak = 0;
  let finished = false;
  const sampling = (async () => {
    while (!finished) {
      const used = await app.evaluate(({ app: main }) =>
        main
          .getAppMetrics()
          .filter(({ name }) => name === 'Kwerro Data')
          .reduce((most, { memory }) => Math.max(most, memory.workingSetSize), 0),
      );
      peak = Math.max(peak, used);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  })();
  await work();
  finished = true;
  await sampling;
  return peak;
}

test('stays fast with 100,000 documents, rendering only what is on screen', async () => {
  const TOTAL = 100_000;
  const seed = new MongoClient(mongod.getUri());
  try {
    const big = seed.db('perf').collection<{ _id: number; n: number; name: string }>('big');
    for (let start = 0; start < TOTAL; start += 10_000) {
      await big.insertMany(
        // Numbered ids: generated ObjectIds can wrap their counter part way and sort out of order.
        Array.from({ length: 10_000 }, (_, i) => ({
          _id: start + i,
          n: start + i,
          name: `user ${start + i}`,
          tags: ['a', 'b', 'c'],
          address: { city: 'Paris', zip: '75001' },
          at: new Date(),
        })),
        { ordered: false },
      );
    }
  } finally {
    await seed.close();
  }

  const page = await app.firstWindow();
  const tree = page.getByRole('tree', { name: 'Connections' });
  await page.getByRole('button', { name: 'Refresh' }).first().click();
  await tree.getByRole('treeitem', { name: /^perf/ }).click();

  const big = tree.getByRole('treeitem', { name: 'big', exact: true });
  await expect(big).toBeVisible();

  // Budget: the first page of a large collection shows within 3 seconds.
  const opened = Date.now();
  await big.click();
  await expect(page.getByRole('tab', { name: 'big', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const panel = page.getByRole('tabpanel', { name: 'big', exact: true });
  const range = panel.getByTestId('page-range');
  await expect(range).toHaveText('1–50 of about 100,000');
  expect(Date.now() - opened).toBeLessThan(3_000);

  // The largest page, with every view keeping only a window of rows in the DOM.
  await panel.getByLabel('Per page').selectOption('1000');
  await expect(range).toHaveText('1–1,000 of about 100,000');
  const view = (name: string) => panel.getByRole('button', { name, exact: true });

  await view('Tree').click();
  const treeView = panel.getByTestId('tree-view');
  await expect(treeView.getByRole('treeitem').first()).toBeVisible();
  expect(await treeView.getByRole('treeitem').count()).toBeLessThan(150);
  await treeView.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect(treeView).toContainText('Document 1,000');

  await view('Table').click();
  const table = panel.getByTestId('table-view');
  expect(await table.getByRole('row').count()).toBeLessThan(100);
  await table.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect(table).toContainText('user 999');

  await view('JSON').click();
  const json = panel.getByTestId('json-view');
  await expect(json).toContainText('Document 1');
  expect(await json.locator('.whitespace-pre').count()).toBeLessThan(150);

  // Moving deep into the collection stays within budget too.
  for (const expected of ['1,001–2,000', '2,001–3,000']) {
    const started = Date.now();
    await panel.getByRole('button', { name: 'Next page' }).click();
    await expect(range).toHaveText(`${expected} of about 100,000`);
    expect(Date.now() - started).toBeLessThan(3_000);
  }

  // A whole export runs in a real data host, whose memory stays small.
  const dir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-big-'));
  try {
    const file = join(dir, 'big.json');
    await answerSaveDialog(file);
    await panel.getByRole('button', { name: 'Export…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Export documents' });
    const peak = await peakDataHostMemory(async () => {
      await dialog.getByRole('button', { name: 'Export…' }).click();
      await expect(dialog.getByRole('status')).toHaveText(`Exported 100,000 documents to ${file}`, {
        timeout: 60_000,
      });
    });
    console.info(`Data host peak while exporting: ${Math.round(peak / 1024)} MB`);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThan(400 * 1024);
    await dialog.getByRole('button', { name: 'Close' }).click();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('imports a large UTF-16 file in a data host, without holding it in memory', async () => {
  const TOTAL = 300_000;
  const dir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-import-'));
  const file = join(dir, 'large.json');
  const pad = 'x'.repeat(320);
  const out = openSync(file, 'w');
  writeSync(out, Buffer.from('\ufeff', 'utf16le'));
  for (let start = 0; start < TOTAL; start += 10_000) {
    const lines = Array.from(
      { length: 10_000 },
      (_, id) => `{"_id":${start + id},"who":"é😀","pad":"${pad}"}\n`,
    );
    writeSync(out, Buffer.from(lines.join(''), 'utf16le'));
  }
  closeSync(out);
  const size = statSync(file).size;
  const page = await app.firstWindow();
  const id = await saveTestConnection('Imports', false);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, file);

  const start = Date.now();
  let result: Awaited<ReturnType<KwerroApi['jobs']['result']>> | undefined;
  try {
    const peak = await peakDataHostMemory(async () => {
      result = await page.evaluate(async (connectionId) => {
        const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
        await api.connections.connect({ id: connectionId });
        const { source } = await api.import.chooseFile({});
        if (!source) throw new Error('no file');
        const inspected = await api.import.inspect({
          sourceId: source.sourceId,
          format: null,
          delimiter: null,
          header: true,
          ownExport: false,
        });
        if (inspected.encoding !== 'utf-16le') throw new Error('not read as UTF-16');
        const { previewId } = await api.import.preview({
          connectionId,
          database: 'imported',
          collection: 'large',
          sourceId: source.sourceId,
          read: {
            format: inspected.format,
            delimiter: ',',
            header: true,
            ownExport: false,
            columns: [],
            fields: [],
          },
          mode: 'skip',
          bypassValidation: false,
        });
        const { job } = await api.import.run({ previewId, confirmation: null, check: false });
        for (;;) {
          const done = await api.jobs.result({ jobId: job.jobId });
          if (done.report) return done;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }, id);
    });
    const seconds = (Date.now() - start) / 1000;
    console.info(
      `Imported ${Math.round(size / 1024 / 1024)} MB in ${seconds.toFixed(1)} s; data host peak ${Math.round(peak / 1024)} MB`,
    );
    expect(result?.report).toMatchObject({ written: TOTAL, failed: 0, errorCode: null });
    expect(result?.job).toMatchObject({ state: 'succeeded', documents: TOTAL, bytes: size });
    expect(peak).toBeGreaterThan(0);
    // Holding the file would take its size on top of the process's own; Windows runs near 140 MB.
    expect(peak).toBeLessThan(size / 1024);

    const seed = new MongoClient(mongod.getUri());
    try {
      const large = seed.db('imported').collection<{ _id: number; who: string }>('large');
      expect(await large.countDocuments()).toBe(TOTAL);
      expect(await large.findOne({ _id: TOTAL - 1 })).toMatchObject({ who: 'é😀' });
      await large.drop();
    } finally {
      await seed.close();
    }
  } finally {
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Saves a connection to the test server through the API; returns its id. */
async function saveTestConnection(
  name: string,
  readOnly: boolean,
  id?: string,
  uri = mongod.getUri(),
): Promise<string> {
  const page = await app.firstWindow();
  const port = Number(new URL(uri).port);
  return page.evaluate(
    async ({ name, readOnly, id, port }) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      const saved = await api.connections.save({
        profile: {
          ...(id && { id }),
          name,
          folder: '',
          color: 'none',
          readOnly,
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
      });
      return saved.profile.id;
    },
    { name, readOnly, id, port },
  );
}

/** Makes main's Open dialog answer with this file, as a user would. */
async function answerOpenDialog(path: string): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [filePath] });
  }, path);
}

test('imports a CSV file by the keyboard: mapping, preview, check, and a report by position', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-import-'));
  const file = join(dir, 'people.csv');
  writeFileSync(file, 'id,name,age,notes\n1,New,30,x\n2,Ann,41,y\n3,Bob,old,z\n');
  const seed = new MongoClient(mongod.getUri());
  const people = seed.db('imports').collection<{ _id: number; name?: string }>('people');
  await people.insertOne({ _id: 1, name: 'stored' });
  const page = await app.firstWindow();
  const id = await saveTestConnection('Import UI', false);
  await page.reload();
  try {
    const panel = await openByKeyboard(page, /Import UI/, 'imports', 'people');
    await answerOpenDialog(file);
    await press(panel.getByRole('button', { name: 'Import…' }));
    const dialog = page.getByRole('dialog', { name: 'Import documents' });
    await press(dialog.getByRole('button', { name: 'Choose file…' }));

    // Read as CSV, with types suggested, and Skip chosen before anyone touches it.
    await expect(dialog.getByRole('radio', { name: 'CSV' })).toBeChecked();
    await expect(dialog.getByRole('radio', { name: 'Skip' })).toBeChecked();
    await expect(dialog.getByRole('combobox', { name: 'Type of id' })).toHaveValue('int32');
    await expect(dialog.getByRole('combobox', { name: 'Type of age' })).toHaveValue('string');

    // Two columns on one name cannot be previewed, and the alert says why.
    const name = dialog.getByRole('textbox', { name: 'Field name for id' });
    await name.fill('name');
    await expect(dialog.getByRole('alert')).toContainText('same place');
    await expect(dialog.getByRole('button', { name: 'Preview' })).toBeDisabled();

    await name.fill('_id');
    await dialog.getByRole('combobox', { name: 'Type of age' }).selectOption('int32');
    await press(dialog.getByRole('checkbox', { name: 'notes' }), 'Space');
    await press(dialog.getByRole('button', { name: 'Preview' }));

    // What would be written, before anything is.
    await expect(dialog.getByText('The collection holds about 1 documents.')).toBeVisible();
    await expect(dialog.getByText('"name":"Ann"')).toBeVisible();
    await expect(dialog.getByRole('list', { name: 'Documents with a problem' })).toContainText(
      'Document 3, line 4: a value does not fit its column’s type',
    );

    // The whole file, with nothing written, and back to the same preview.
    await press(dialog.getByRole('button', { name: 'Check whole file' }));
    await expect(dialog.getByText('Checked 3 documents, and 1 cannot be imported.')).toBeVisible();
    expect(await people.countDocuments()).toBe(1);
    await press(dialog.getByRole('button', { name: 'Back to preview' }));

    await press(dialog.getByRole('button', { name: 'Import', exact: true }));
    await expect(dialog.getByTestId('import-written')).toHaveText('1');
    await expect(dialog.getByTestId('import-skipped')).toHaveText('1');
    await expect(dialog.getByTestId('import-failed')).toHaveText('1');
    await press(dialog.getByRole('button', { name: 'Close' }));
    await expect(dialog).toHaveCount(0);

    // The tab shows what came in, and the toolbar is back to its usual self.
    await expect(panel.getByTestId('page-range')).toContainText('1–2 of');
    await expect(panel.getByRole('button', { name: 'Import…' })).toBeFocused();
    expect(await people.find().sort({ _id: 1 }).toArray()).toEqual([
      { _id: 1, name: 'stored' },
      { _id: 2, name: 'Ann', age: 41 },
    ]);

    // Replace changes stored documents, so it takes the collection's name.
    await press(panel.getByRole('button', { name: 'Import…' }));
    await press(dialog.getByRole('button', { name: 'Choose file…' }));
    await expect(dialog.getByRole('radio', { name: 'CSV' })).toBeChecked();
    await dialog.getByRole('textbox', { name: 'Field name for id' }).fill('_id');
    await press(dialog.getByRole('radio', { name: 'Skip' }), 'ArrowRight');
    await expect(dialog.getByRole('radio', { name: 'Replace' })).toBeChecked();
    await press(dialog.getByRole('button', { name: 'Preview' }));
    const run = dialog.getByRole('button', { name: 'Import', exact: true });
    await expect(run).toBeDisabled();
    const confirm = dialog.getByRole('textbox', { name: /^Type the collection name/ });
    await confirm.fill('People');
    await expect(run).toBeDisabled();
    await confirm.fill('people');
    await press(run);
    await expect(dialog.getByTestId('import-written')).toHaveText('3');
    await press(dialog.getByRole('button', { name: 'Close' }));
    expect(await people.findOne({ _id: 1 })).toMatchObject({ name: 'New', age: '30' });
  } finally {
    await people.drop();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('imports into a new collection named from a database’s menu, by the keyboard', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-import-new-'));
  const file = join(dir, 'fresh.json');
  writeFileSync(file, '{"_id":1,"n":"one"}\n{"_id":2,"n":"two"}\n');
  const seed = new MongoClient(mongod.getUri());
  const db = seed.db('newimports');
  await db.collection<{ _id: number }>('existing').insertOne({ _id: 0 });
  const page = await app.firstWindow();
  const id = await saveTestConnection('Import new UI', false);
  await page.reload();
  try {
    const tree = page.getByRole('tree', { name: 'Connections' });
    await press(tree.getByRole('treeitem', { name: /Import new UI/ }), 'ArrowRight');
    const database = tree.getByRole('treeitem', { name: /^newimports/ });
    await press(database, 'Shift+F10');
    await press(page.getByRole('menuitem', { name: 'Import into a new collection…' }));

    // Names the server would refuse cannot go on; one that exists is said to.
    const naming = page.getByRole('dialog', { name: 'Import into a new collection' });
    const name = naming.getByRole('textbox', { name: 'Collection name' });
    const next = naming.getByRole('button', { name: 'Continue' });
    await expect(next).toBeDisabled();
    await name.fill('a$b');
    await expect(naming).toContainText('cannot hold $');
    await expect(next).toBeDisabled();
    await name.fill('system.js');
    await expect(naming).toContainText('belong to the server');
    await name.fill('existing');
    await expect(naming).toContainText('the import adds to it');
    await name.fill('fresh');
    await expect(next).toBeEnabled();
    await name.press('Enter');
    await expect(naming).toHaveCount(0);

    // The new collection's tab opens with its import dialog, which has the focus.
    const dialog = page.getByRole('dialog', { name: 'Import documents' });
    await expect(dialog).toContainText('Reads a file into newimports.fresh.');
    await expect(dialog.locator(':focus')).toHaveCount(1);
    await answerOpenDialog(file);
    await press(dialog.getByRole('button', { name: 'Choose file…' }));
    await expect(dialog.getByRole('radio', { name: 'JSON' })).toBeChecked();
    await press(dialog.getByRole('button', { name: 'Preview' }));
    await expect(
      dialog.getByText('The collection does not exist yet, and the import creates it.'),
    ).toBeVisible();
    await press(dialog.getByRole('button', { name: 'Import', exact: true }));
    await expect(dialog.getByTestId('import-written')).toHaveText('2');
    await press(dialog.getByRole('button', { name: 'Close' }));
    await expect(dialog).toHaveCount(0);

    // The tab shows the documents, and the tree lists the collection.
    const panel = page.getByRole('tabpanel');
    await expect(panel.getByRole('heading', { name: 'newimports.fresh' })).toBeVisible();
    await expect(panel.getByTestId('page-range')).toContainText('1–2 of');
    await press(database, 'ArrowRight');
    await expect(tree.getByRole('treeitem', { name: 'fresh', exact: true })).toBeVisible();
    expect(await db.collection('fresh').find().sort({ _id: 1 }).toArray()).toEqual([
      { _id: 1, n: 'one' },
      { _id: 2, n: 'two' },
    ]);
  } finally {
    await db.dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runs app commands from the keyboard: tabs, areas and a new connection', async () => {
  const seed = new MongoClient(mongod.getUri());
  await seed.db('keys').collection('alpha').insertOne({ n: 1 });
  await seed.db('keys').collection('beta').insertOne({ n: 2 });
  const page = await app.firstWindow();
  const id = await saveTestConnection('Keys UI', false);
  await page.reload();
  try {
    await openByKeyboard(page, /Keys UI/, 'keys', 'alpha');
    const tree = page.getByRole('tree', { name: 'Connections' });
    await press(tree.getByRole('treeitem', { name: 'beta', exact: true }));
    const strip = page.getByRole('tablist', { name: 'Open collections' });
    const alpha = strip.getByRole('tab', { name: /alpha/ });
    const beta = strip.getByRole('tab', { name: /beta/ });
    await expect(beta).toHaveAttribute('aria-selected', 'true');

    // The first tab by number, then the next one; each takes focus in the strip.
    await page.keyboard.press('ControlOrMeta+1');
    await expect(alpha).toHaveAttribute('aria-selected', 'true');
    await expect(alpha).toBeFocused();
    await page.keyboard.press('Control+Tab');
    await expect(beta).toHaveAttribute('aria-selected', 'true');
    await expect(beta).toBeFocused();

    // F6 walks the areas: tab strip, content, sidebar, and round again; Shift+F6 goes back.
    const inArea = (area: string) =>
      page.evaluate(
        (name) =>
          document.querySelector(`[data-area="${name}"]`)?.contains(document.activeElement) ??
          false,
        area,
      );
    await page.keyboard.press('F6');
    await expect.poll(() => inArea('content')).toBe(true);
    await page.keyboard.press('F6');
    await expect(tree.getByRole('treeitem', { name: 'beta', exact: true })).toBeFocused();
    await page.keyboard.press('F6');
    await expect(beta).toBeFocused();
    await page.keyboard.press('Shift+F6');
    await expect(tree.getByRole('treeitem', { name: 'beta', exact: true })).toBeFocused();

    // Closing the tab in front leaves the other.
    await page.keyboard.press('ControlOrMeta+W');
    await expect(beta).toHaveCount(0);
    await expect(alpha).toHaveAttribute('aria-selected', 'true');

    // A new connection, from anywhere; while its dialog is open, its keys are its own.
    await page.keyboard.press('ControlOrMeta+N');
    const editor = page.getByRole('dialog', { name: 'New connection' });
    await expect(editor).toBeVisible();
    await page.keyboard.press('ControlOrMeta+W');
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    await expect(alpha).toHaveCount(1);
    await page.keyboard.press('ControlOrMeta+W');
    await expect(alpha).toHaveCount(0);
  } finally {
    await seed.db('keys').dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
  }
});

test('finds commands and collections in the palette, by the keyboard', async () => {
  const seed = new MongoClient(mongod.getUri());
  await seed.db('palette').collection('invoices').insertOne({ n: 1 });
  await seed.db('palette').collection('customers').insertOne({ n: 2 });
  const page = await app.firstWindow();
  const id = await saveTestConnection('Palette UI', false);
  await page.reload();
  try {
    // A command by a few of its letters; the best match is active, Enter runs it.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kwerro Studio');
    await page.keyboard.press('ControlOrMeta+Shift+P');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const input = palette.getByRole('combobox', { name: 'Type a command' });
    await expect(input).toBeFocused();
    await input.fill('newcon');
    const options = palette.getByRole('option');
    await expect(options.first()).toHaveText(/New connection/);
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    await expect(input).toHaveAttribute('aria-activedescendant', /option-0$/);
    await expect(palette.getByRole('status')).toHaveText(/result/);
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    const editor = page.getByRole('dialog', { name: 'New connection' });
    await expect(editor).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();

    // A command that cannot run now is listed, but Enter does nothing.
    await page.keyboard.press('ControlOrMeta+Shift+P');
    await input.fill('close tab');
    await expect(options.first()).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter');
    await expect(palette).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();

    // Go to: the collections the sidebar has listed.
    const tree = page.getByRole('tree', { name: 'Connections' });
    const connection = tree.getByRole('treeitem', { name: /Palette UI/ });
    await press(connection, 'ArrowRight');
    const database = tree.getByRole('treeitem', { name: /^palette/ });
    await press(database, 'ArrowRight');
    await expect(tree.getByRole('treeitem', { name: 'customers', exact: true })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+P');
    const goTo = page.getByRole('dialog', { name: 'Go to' });
    const where = goTo.getByRole('combobox');
    await expect(where).toBeFocused();
    await where.fill('palinv');
    await expect(goTo.getByRole('option').first()).toHaveText(/palette\.invoices/);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(goTo).toBeHidden();
    await expect(page.getByRole('heading', { name: 'palette.invoices' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+W');
  } finally {
    await seed.db('palette').dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
  }
});

test('changes settings and shows the shortcut sheet, by the keyboard', async () => {
  const seed = new MongoClient(mongod.getUri());
  await seed.db('settingsdb').collection('things').insertOne({ n: 1 });
  const page = await app.firstWindow();
  const id = await saveTestConnection('Settings UI', false);
  await page.reload();
  const settingsNow = () =>
    page.evaluate(() => (window as unknown as { kwerro: KwerroApi }).kwerro.settings.get());
  try {
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kwerro Studio');
    await page.keyboard.press('ControlOrMeta+Comma');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toBeVisible();

    // The theme, by the arrow keys in its group of radio buttons.
    await press(settings.getByRole('radio', { name: 'Same as the system' }), 'ArrowRight');
    await expect(settings.getByRole('radio', { name: 'Light' })).toBeChecked();
    await expect.poll(async () => (await settingsNow()).theme).toBe('light');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await settingsNow()).theme).toBe('system');

    // A click (or Enter) on a collection now opens its query script.
    await press(settings.getByRole('radio', { name: 'Fields' }), 'ArrowRight');
    await expect.poll(async () => (await settingsNow()).collectionOpenMode).toBe('script');
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    const panel = await openByKeyboard(page, /Settings UI/, 'settingsdb', 'things');
    await queryEditor(panel, 'Query script');
    await page.keyboard.press('ControlOrMeta+W');

    // The sheet, from Settings and from F1, searchable by what a key does.
    await page.keyboard.press('ControlOrMeta+Comma');
    await press(settings.getByRole('radio', { name: 'Query script' }), 'ArrowLeft');
    await expect.poll(async () => (await settingsNow()).collectionOpenMode).toBe('fields');
    await press(settings.getByRole('button', { name: 'Show keyboard shortcuts' }));
    const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(sheet).toBeVisible();
    await expect(settings).toBeHidden();
    await expect(sheet.getByRole('row', { name: /Command palette/ }).getByRole('cell')).toHaveText(
      process.platform === 'darwin' ? '⇧⌘P' : 'Ctrl+Shift+P',
    );
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await page.keyboard.press('F1');
    await expect(sheet).toBeVisible();
    await sheet.getByRole('searchbox', { name: 'Search shortcuts' }).fill('close tab');
    await expect(sheet.getByRole('row')).toHaveCount(1);
    await page.keyboard.press('Escape');
  } finally {
    await page.evaluate(() =>
      (window as unknown as { kwerro: KwerroApi }).kwerro.settings.set({
        theme: 'system',
        collectionOpenMode: 'fields',
      }),
    );
    await seed.db('settingsdb').dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
  }
});

test('passes the accessibility checks in every view and both themes', async () => {
  test.setTimeout(180_000);
  const seed = new MongoClient(mongod.getUri());
  const docs = seed.db('a11y').collection('docs');
  await docs.insertMany(
    Array.from({ length: 5 }, (_, n) => ({ n, name: `doc ${n}`, tags: ['a', 'b'] })),
  );
  await docs.createIndex({ name: 1 });
  const page = await app.firstWindow();
  const id = await saveTestConnection('A11y UI', false);
  await page.reload();
  const problems: string[] = [];
  const audit = async (view: string) => {
    for (const problem of await auditAccessibility(page)) problems.push(`${view}: ${problem}`);
  };
  const inDialog = async (key: string, name: string, view: string) => {
    await page.keyboard.press(key);
    const dialog = page.getByRole('dialog', { name });
    await expect(dialog).toBeVisible();
    await audit(view);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  };
  await page.emulateMedia({ colorScheme: null });
  try {
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (value) =>
          (window as unknown as { kwerro: KwerroApi }).kwerro.settings.set({ theme: value }),
        theme,
      );
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kwerro Studio');
      await audit(`${theme}, start`);
      await inDialog('ControlOrMeta+N', 'New connection', `${theme}, new connection`);
      await inDialog('ControlOrMeta+Comma', 'Settings', `${theme}, settings`);
      await inDialog('F1', 'Keyboard shortcuts', `${theme}, shortcuts`);
      await inDialog('ControlOrMeta+Shift+P', 'Command palette', `${theme}, palette`);

      const panel = await openByKeyboard(page, /A11y UI/, 'a11y', 'docs');
      await expect(panel.getByRole('tree', { name: /Documents/ })).toBeVisible();
      await audit(`${theme}, documents as a tree`);
      for (const view of ['Table', 'JSON']) {
        await press(panel.getByRole('button', { name: view, exact: true }));
        await audit(`${theme}, documents as ${view}`);
      }
      const sections = panel.getByRole('tablist', { name: 'Collection sections' });
      for (const section of ['Indexes', 'Aggregation']) {
        await press(sections.getByRole('tab', { name: section }));
        await expect(sections.getByRole('tab', { name: section })).toHaveAttribute(
          'aria-selected',
          'true',
        );
        await audit(`${theme}, ${section}`);
      }
      // The server tab and a shell, from the menu, on the connection of the tab in front.
      for (const [command, view] of [
        ['server.open', 'server status'],
        ['shell.open', 'shell'],
      ] as const) {
        await app.evaluate(({ Menu }, id) => {
          Menu.getApplicationMenu()?.getMenuItemById(id)?.click();
        }, command);
        if (command === 'shell.open') {
          await expect(page.getByTestId('shell-status')).toHaveText('Ready');
        } else {
          await expect(page.getByRole('tab', { name: 'Server', exact: true })).toHaveAttribute(
            'aria-selected',
            'true',
          );
        }
        await audit(`${theme}, ${view}`);
        await page.keyboard.press('ControlOrMeta+W');
      }
      await press(sections.getByRole('tab', { name: 'Documents' }));
      if (theme === 'light') {
        await panel.getByRole('button', { name: 'Tree', exact: true }).focus();
        for (const stop of await focusStopsWithoutRing(page, 40)) {
          problems.push(`focus ring missing: ${stop}`);
        }
      }
      await page.keyboard.press('ControlOrMeta+W');
    }
  } finally {
    await page.evaluate(() =>
      (window as unknown as { kwerro: KwerroApi }).kwerro.settings.set({ theme: 'system' }),
    );
    await page.emulateMedia({ colorScheme: 'light' });
    await seed.db('a11y').dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      await (window as unknown as { kwerro: KwerroApi }).kwerro.connections.disconnect({
        id: connectionId,
      });
      await (window as unknown as { kwerro: KwerroApi }).kwerro.connections.delete({
        id: connectionId,
      });
    }, id);
  }
  expect(problems).toEqual([]);
});

test('manages indexes by the keyboard: builds, hides, expires and drops one by name', async () => {
  const seed = new MongoClient(mongod.getUri());
  const items = seed.db('indexing').collection<{ _id: number; sku: string; at: Date }>('items');
  await items.insertMany(
    Array.from({ length: 20 }, (_, i) => ({ _id: i, sku: `s${i}`, at: new Date() })),
  );
  await items.createIndex({ at: 1 });
  const page = await app.firstWindow();
  const id = await saveTestConnection('Index UI', false);
  await page.reload();
  try {
    const panel = await openByKeyboard(page, /Index UI/, 'indexing', 'items');
    const sections = panel.getByRole('tablist', { name: 'Collection sections' });
    await press(sections.getByRole('tab', { name: 'Indexes' }));
    const table = panel.getByRole('table', { name: 'Indexes' });
    await expect(table.getByRole('row', { name: /at_1/ })).toBeVisible();

    // A new unique index: checked as typed, written out as Script mode would, reviewed, built.
    await press(panel.getByRole('button', { name: 'New index…' }));
    const dialog = page.getByRole('dialog', { name: 'New index on items' });
    await dialog.getByRole('combobox', { name: 'Field 1', exact: true }).fill('sku');
    await press(dialog.getByRole('checkbox', { name: /^Unique/ }), 'Space');
    await expect(dialog.getByTestId('index-statement')).toHaveText(
      'db.items.createIndex({ sku: 1 }, { unique: true })',
    );
    const kind = dialog.getByRole('combobox', { name: 'How field 1 is indexed' });
    await kind.selectOption('hashed');
    await expect(dialog.getByTestId('index-problems')).toContainText(
      'A hashed index cannot be unique.',
    );
    await expect(dialog.getByRole('button', { name: 'Review' })).toBeDisabled();
    await kind.selectOption('1');
    await press(dialog.getByRole('button', { name: 'Review' }));
    await expect(dialog.getByTestId('index-preview')).toContainText('about 20 documents');
    await press(dialog.getByRole('button', { name: 'Build index' }));
    await expect(dialog).toBeHidden();
    await expect(panel.getByText('Index sku_1 was built.')).toBeVisible();
    await expect(table.getByRole('row', { name: /sku_1/ })).toContainText('Unique');

    // Hidden from the planner, through the row's actions.
    await press(table.getByRole('button', { name: 'Actions for sku_1' }));
    await press(page.getByRole('menuitem', { name: 'Hide from the planner' }));
    const hide = page.getByRole('dialog', { name: 'Hide index sku_1' });
    await expect(hide.getByTestId('index-statement')).toHaveText('db.items.hideIndex("sku_1")');
    await press(hide.getByRole('button', { name: 'Hide index' }));
    await expect(hide).toBeHidden();
    await expect(table.getByRole('row', { name: /sku_1/ })).toContainText('Hidden');

    // A plain index made to expire documents.
    await press(table.getByRole('button', { name: 'Actions for at_1' }));
    await press(page.getByRole('menuitem', { name: 'Expire documents…' }));
    const ttl = page.getByRole('dialog', { name: 'Expire documents with at_1' });
    await ttl.getByRole('textbox', { name: 'Seconds after the date' }).fill('86400');
    await press(ttl.getByRole('button', { name: 'Review' }));
    await expect(ttl.getByTestId('index-preview')).toContainText('does not expire documents yet');
    await press(ttl.getByRole('button', { name: 'Change' }));
    await expect(ttl).toBeHidden();
    await expect(table.getByRole('row', { name: /at_1/ })).toContainText('Expires after');

    // Dropping asks for the index's name typed.
    await press(table.getByRole('button', { name: 'Actions for sku_1' }));
    await press(page.getByRole('menuitem', { name: 'Drop…' }));
    const drop = page.getByRole('dialog', { name: 'Drop index sku_1' });
    await expect(drop.getByTestId('index-preview')).toContainText('cannot be undone');
    const run = drop.getByRole('button', { name: 'Drop index' });
    await expect(run).toBeDisabled();
    await drop.getByRole('textbox', { name: 'Type sku_1 to confirm' }).fill('sku_');
    await expect(run).toBeDisabled();
    await drop.getByRole('textbox', { name: 'Type sku_1 to confirm' }).fill('sku_1');
    await press(run);
    await expect(drop).toBeHidden();
    await expect(table.getByRole('row', { name: /sku_1/ })).toHaveCount(0);
    const left = (await items.listIndexes().toArray()) as Document[];
    expect(left.map((index) => String(index['name']))).toEqual(['_id_', 'at_1']);
  } finally {
    await seed.db('indexing').dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
  }
});

test('shows server status and current operations, and kills one by the keyboard', async () => {
  const seed = new MongoClient(mongod.getUri());
  const slow = seed.db('serverops').collection<{ _id: number }>('slow');
  await slow.insertMany(Array.from({ length: 300 }, (_, i) => ({ _id: i })));
  const page = await app.firstWindow();
  const id = await saveTestConnection('Server UI', false);
  await page.reload();
  // A query that takes about 30 s, from another client: ended by Kill below.
  const ended = slow
    .find({ $where: 'sleep(100) || true' })
    .toArray()
    .then(
      () => 'finished',
      (error: unknown) => error,
    );
  try {
    const tree = page.getByRole('tree', { name: 'Connections' });
    const row = tree.getByRole('treeitem', { name: /Server UI/ });
    await press(row, 'ArrowRight');
    await expect(tree.getByRole('treeitem', { name: /^serverops/ })).toBeVisible();
    await press(row, 'Shift+F10');
    await press(page.getByRole('menuitem', { name: 'Server status' }));
    const panel = page.getByRole('tabpanel');
    await expect(panel.getByRole('heading', { name: 'Server UI: server' })).toBeVisible();
    await expect(panel.getByTestId('server-identity')).toContainText('MongoDB');
    await expect(panel.getByRole('region', { name: 'Connections' })).toContainText('Open');
    await expect(panel.getByRole('combobox', { name: 'Refresh' })).toHaveValue('5');

    // Operations: found by namespace, its command shown without values until asked.
    const sections = panel.getByRole('tablist', { name: 'Server sections' });
    await press(sections.getByRole('tab', { name: 'Operations' }));
    await panel.getByRole('textbox', { name: 'Database or collection' }).fill('serverops.slow');
    await press(panel.getByRole('button', { name: 'Refresh', exact: true }));
    const operation = panel.getByRole('button', { name: 'Show query on serverops.slow' });
    await press(operation);
    const details = panel.getByRole('region', { name: 'Operation details' });
    await expect(details.getByTestId('operation-command')).toContainText(
      'filter: { $where: string }',
    );
    await expect(details).not.toContainText('sleep(100)');
    await press(details.getByRole('button', { name: 'Show values' }));
    await expect(details).toContainText('sleep(100)');

    // Kill asks first, then ends it on the server.
    await press(details.getByRole('button', { name: 'Kill operation' }));
    const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(confirm).toContainText('This ends the query on serverops.slow now.');
    await press(confirm.getByRole('button', { name: 'Kill operation' }));
    await expect(panel.getByText(/^Operation .+ was killed\.$/)).toBeVisible();
    expect(await ended).toMatchObject({ code: 11601 });
    await press(panel.getByRole('button', { name: 'Refresh', exact: true }));
    await expect(panel.getByTestId('server-ops-count')).toHaveText('0 operations.');
  } finally {
    // A query left running would hold the drop (and the server's stop) until it ends.
    const left = await seed
      .db('admin')
      .aggregate<{ opid: number }>([
        { $currentOp: { allUsers: true } },
        { $match: { ns: 'serverops.slow' } },
      ])
      .toArray();
    for (const { opid } of left) await seed.db('admin').command({ killOp: 1, op: opid });
    await ended;
    await seed.db('serverops').dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
  }
});

test('shows a database’s users and roles from its menu, built-in roles marked', async () => {
  const seed = new MongoClient(mongod.getUri());
  const db = seed.db('accessdb');
  await db.collection('reports').insertOne({ n: 1 });
  await db.command({
    createRole: 'viewer',
    privileges: [{ resource: { db: 'accessdb', collection: 'reports' }, actions: ['find'] }],
    roles: [{ role: 'read', db: 'accessdb' }],
  });
  await db.command({
    createUser: 'reporter',
    pwd: 'reporter-password',
    roles: [{ role: 'viewer', db: 'accessdb' }],
  });
  const page = await app.firstWindow();
  const id = await saveTestConnection('Access UI', false);
  await page.reload();
  try {
    const tree = page.getByRole('tree', { name: 'Connections' });
    await press(tree.getByRole('treeitem', { name: /Access UI/ }), 'ArrowRight');
    const database = tree.getByRole('treeitem', { name: /^accessdb/ });
    await press(database, 'Shift+F10');
    await press(page.getByRole('menuitem', { name: 'Users and roles' }));
    const panel = page.getByRole('tabpanel');
    await expect(panel.getByRole('combobox', { name: 'Database' })).toHaveValue('accessdb');

    const users = panel.getByRole('table', { name: 'Users' });
    await expect(users.getByRole('row', { name: /reporter@accessdb/ })).toContainText(
      'viewer@accessdb',
    );
    await press(users.getByRole('button', { name: 'reporter@accessdb' }));
    const details = panel.getByTestId('user-details');
    await expect(details).toContainText('read@accessdb');
    await expect(details.getByRole('table', { name: /Every privilege/ })).toContainText(
      'accessdb.reports',
    );
    await expect(page.getByTestId('server-users')).not.toContainText('reporter-password');

    const roles = panel.getByRole('table', { name: 'Roles' });
    await expect(roles.getByRole('row', { name: /viewer@accessdb/ })).not.toContainText('built-in');
    await press(panel.getByRole('checkbox', { name: 'Built-in roles too' }), 'Space');
    await expect(roles.getByRole('row', { name: /^read@accessdb/ })).toContainText('built-in');
  } finally {
    await db.command({ dropUser: 'reporter' });
    await db.dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
  }
});

test('analyses a collection’s schema by the keyboard: types, presence and values', async () => {
  const seed = new MongoClient(mongod.getUri());
  const people = seed.db('schemadb').collection<{ _id: number }>('people');
  await people.insertMany(
    Array.from({ length: 50 }, (_, i) => ({
      _id: i,
      status: i % 5 === 0 ? 'paused' : 'active',
      age: i % 10 === 0 ? 'unknown' : 20 + i,
      ...(i % 2 === 0 && { nickname: `n${i}` }),
    })),
  );
  const page = await app.firstWindow();
  const id = await saveTestConnection('Schema UI', false);
  await page.reload();
  try {
    const panel = await openByKeyboard(page, /Schema UI/, 'schemadb', 'people');
    const sections = panel.getByRole('tablist', { name: 'Collection sections' });
    await press(sections.getByRole('tab', { name: 'Schema' }));
    const schema = panel.getByTestId('schema-panel');
    await schema.getByRole('combobox', { name: 'Sample' }).selectOption('100');
    await press(schema.getByRole('button', { name: 'Analyze' }));
    await expect(schema.getByTestId('schema-summary')).toHaveText(
      '50 documents sampled; 4 fields.',
    );
    await expect(schema).toContainText('fewer documents than the sample size');

    const fields = schema.getByTestId('schema-field');
    const age = fields.filter({ has: page.getByRole('button', { name: 'age', exact: true }) });
    await expect(age).toContainText('int 90%');
    await expect(age).toContainText('string 10%');
    await expect(
      fields.filter({ has: page.getByRole('button', { name: 'nickname', exact: true }) }),
    ).toContainText('50%');

    const status = fields.filter({
      has: page.getByRole('button', { name: 'status', exact: true }),
    });
    await press(status.getByRole('button', { name: 'status', exact: true }));
    const top = status.getByRole('region', { name: 'Most common values' });
    await expect(top).toContainText('active');
    await expect(top).toContainText('40');
    await expect(top).toContainText('2 distinct');
    await press(age.getByRole('button', { name: 'age', exact: true }));
    await expect(age.getByRole('region', { name: 'Numbers' })).toContainText('From 21 to 69');
  } finally {
    await seed.db('schemadb').dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
  }
});

test('browses a GridFS bucket by the keyboard: preview, save, upload and delete', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-gridfs-'));
  const seed = new MongoClient(mongod.getUri());
  const db = seed.db('gridfsdb');
  const stored = new GridFSBucket(db);
  const notes = 'first line\nsecond line\n';
  await new Promise<void>((resolve, reject) => {
    const upload = stored.openUploadStream('notes.txt');
    upload.once('finish', () => resolve());
    upload.once('error', reject);
    upload.end(Buffer.from(notes));
  });
  const page = await app.firstWindow();
  const id = await saveTestConnection('GridFS UI', false);
  await page.reload();
  try {
    const tree = page.getByRole('tree', { name: 'Connections' });
    await press(tree.getByRole('treeitem', { name: /GridFS UI/ }), 'ArrowRight');
    const database = tree.getByRole('treeitem', { name: /^gridfsdb/ });
    await expect(database).toBeVisible();
    await press(database, 'ArrowRight');
    await press(tree.getByRole('treeitem', { name: /^fs\.chunks/ }), 'Shift+F10');
    await press(page.getByRole('menuitem', { name: 'Open as GridFS bucket' }));
    const files = page.getByTestId('files-panel');
    const table = files.getByRole('table', { name: 'Files' });
    await expect(table.getByRole('row', { name: /notes\.txt/ })).toContainText('23 byte');

    // Preview shows its text; Save writes it to the place chosen.
    await press(table.getByRole('button', { name: 'Preview notes.txt' }));
    const preview = page.getByRole('dialog', { name: 'Preview of notes.txt' });
    await expect(preview.getByTestId('file-preview')).toContainText('second line');
    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    // The dialog gives focus back to Preview as it closes; wait for that before moving on.
    await expect(table.getByRole('button', { name: 'Preview notes.txt' })).toBeFocused();
    const saved = join(dir, 'saved.txt');
    await answerSaveDialog(saved);
    await press(table.getByRole('button', { name: 'Save notes.txt' }));
    const job = files.getByTestId('file-job').first();
    await expect(job.getByTestId('file-job-state')).toHaveText('Done');
    expect(readFileSync(saved, 'utf8')).toBe(notes);

    // Upload a file, named in the bucket as typed.
    const local = join(dir, 'report.bin');
    writeFileSync(local, Buffer.alloc(300 * 1024, 7));
    await answerOpenDialog(local);
    await press(files.getByRole('button', { name: 'Upload…' }));
    const upload = page.getByRole('dialog', { name: 'Upload a file' });
    await upload.getByRole('textbox', { name: 'Name in the bucket' }).fill('report-2026.bin');
    await press(upload.getByRole('button', { name: 'Upload…' }));
    await expect(upload).toBeHidden();
    await expect(table.getByRole('row', { name: /report-2026\.bin/ })).toContainText('300 kB');
    expect(await db.collection('fs.chunks').countDocuments()).toBe(3);

    // Deleting one asks first, then takes its document and chunks.
    await press(table.getByRole('button', { name: 'Delete report-2026.bin' }));
    await press(
      page
        .getByRole('alertdialog')
        .or(page.getByRole('dialog'))
        .getByRole('button', { name: 'Delete' }),
    );
    await expect(table.getByRole('row', { name: /report-2026\.bin/ })).toHaveCount(0);
    expect(await db.collection('fs.chunks').countDocuments()).toBe(1);
  } finally {
    await db.dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stops an import, says what stayed, and finds a running one again after a reload', async () => {
  const TOTAL = 600_000;
  const dir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-import-'));
  const file = join(dir, 'many.json');
  const out = openSync(file, 'w');
  for (let start = 0; start < TOTAL; start += 10_000) {
    const lines = Array.from({ length: 10_000 }, (_, at) => `{"_id":${start + at}}\n`);
    writeSync(out, lines.join(''));
  }
  closeSync(out);
  const seed = new MongoClient(mongod.getUri());
  const many = seed.db('imports').collection<{ _id: number }>('many');
  await many.insertOne({ _id: 0 });
  const page = await app.firstWindow();
  const id = await saveTestConnection('Import jobs', false);
  await page.reload();
  try {
    let panel = await openByKeyboard(page, /Import jobs/, 'imports', 'many');
    await answerOpenDialog(file);
    const dialog = page.getByRole('dialog', { name: 'Import documents' });
    const startRun = async () => {
      await press(panel.getByRole('button', { name: 'Import…' }));
      await press(dialog.getByRole('button', { name: 'Choose file…' }));
      await expect(dialog.getByRole('radio', { name: 'JSON' })).toBeChecked();
      await press(dialog.getByRole('button', { name: 'Preview' }));
      await press(dialog.getByRole('button', { name: 'Import', exact: true }));
    };

    await startRun();
    await press(dialog.getByRole('button', { name: 'Stop' }));
    await expect(dialog.getByText('The import was stopped.')).toBeVisible({ timeout: 30_000 });
    await expect(
      dialog.getByText('What was written stays in the collection.', { exact: false }),
    ).toBeVisible();
    const written = Number(
      (await dialog.getByTestId('import-written').textContent())?.replaceAll(',', ''),
    );
    expect(written).toBeLessThan(TOTAL);
    expect(await many.countDocuments()).toBe(written + 1);
    await press(dialog.getByRole('button', { name: 'Close' }));

    // Skip finishes what was stopped, and the job does not depend on the window.
    await startRun();
    await press(dialog.getByRole('button', { name: 'Keep running and hide' }));
    await expect(dialog).toHaveCount(0);
    await page.reload();
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
            const { jobs } = await api.jobs.list({});
            return jobs.filter(({ state }) => state === 'running').length;
          }),
        { timeout: 60_000 },
      )
      .toBe(0);

    // It ended with no window listening, and only asking main can find it.
    await page.reload();
    panel = await openByKeyboard(page, /Import jobs/, 'imports', 'many');
    await press(panel.getByRole('button', { name: 'Import finished' }));
    await expect(dialog.getByText('The import finished.')).toBeVisible({ timeout: 60_000 });
    expect(await many.countDocuments()).toBe(TOTAL);
    await press(dialog.getByRole('button', { name: 'Close' }));

    // Its report was read: it does not come back after another reload.
    await page.reload();
    panel = await openByKeyboard(page, /Import jobs/, 'imports', 'many');
    await expect(panel.getByRole('button', { name: 'Import…' })).toBeEnabled();
  } finally {
    await many.drop();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dumps from the tree on a read-only connection, and finds a running dump after a reload', async () => {
  const TOTAL = 200_000;
  const dir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-dump-'));
  const seed = new MongoClient(mongod.getUri());
  const big = seed.db('dumps').collection<{ _id: number }>('big');
  for (let start = 0; start < TOTAL; start += 10_000) {
    await big.insertMany(
      Array.from({ length: 10_000 }, (_, at) => ({ _id: start + at, pad: 'x'.repeat(200) })),
    );
  }
  await seed.db('dumps').createCollection('big_view', { viewOn: 'big', pipeline: [] });
  const page = await app.firstWindow();
  const id = await saveTestConnection('Dump UI', true);
  await page.reload();
  try {
    await openByKeyboard(page, /Dump UI/, 'dumps', 'big');
    const tree = page.getByRole('tree', { name: 'Connections' });
    const dialog = page.getByRole('dialog', { name: 'Dump' });
    // Its name grows by the collection's size once that is known.
    const bigRow = tree.getByRole('treeitem', { name: /^big( |$)/ });
    const openDump = async (row: Locator) => {
      await openRowMenu(page, row);
      await press(page.getByRole('menuitem', { name: 'Dump…' }));
      await expect(dialog).toBeVisible();
    };

    // Restore would refuse a system database, so a dump of one is not offered.
    await openRowMenu(page, tree.getByRole('treeitem', { name: /^admin/ }));
    await expect(page.getByRole('menuitem', { name: /^Dump…/ })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: /^Dump…/ })).toHaveCount(0);

    // The whole database to a folder, read-only as it is: a dump only reads.
    const folder = join(dir, 'whole-dump');
    await answerSaveDialog(folder);
    await openDump(tree.getByRole('treeitem', { name: /^dumps/ }));
    await press(dialog.getByRole('radio', { name: 'Archive' }), 'ArrowRight');
    await expect(dialog.getByRole('radio', { name: 'Folder' })).toBeChecked();
    await press(dialog.getByRole('checkbox', { name: 'Compress with gzip' }), 'Space');
    let peak = 0;
    peak = await peakDataHostMemory(async () => {
      await press(dialog.getByRole('button', { name: 'Dump…' }));
      await expect(dialog.getByRole('status')).toHaveText(`Dumped 200,000 documents to ${folder}`, {
        timeout: 60_000,
      });
    });
    console.info(`Data host peak while dumping: ${Math.round(peak / 1024)} MB`);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThan(400 * 1024);
    await press(dialog.getByRole('button', { name: 'Close' }));
    expect(readdirSync(join(folder, 'dumps')).sort()).toEqual([
      'big.bson',
      'big.metadata.json',
      'big_view.metadata.json',
      'prelude.json',
    ]);
    expect(statSync(join(folder, 'dumps', 'big.bson')).size).toBeGreaterThan(TOTAL * 200);

    // A file the user closes the dialog on is no dump at all.
    await answerSaveDialog(null);
    await openDump(bigRow);
    await press(dialog.getByRole('button', { name: 'Dump…' }));
    await expect(dialog.getByRole('button', { name: 'Dump…' })).toBeEnabled();
    await press(dialog.getByRole('button', { name: 'Close' }));
    await expect(page.getByRole('list', { name: 'Dumps' })).toHaveCount(0);

    // Stopped: nothing stays behind.
    const stopped = join(dir, 'stopped.archive.gz');
    await answerSaveDialog(stopped);
    await openDump(bigRow);
    await press(dialog.getByRole('button', { name: 'Dump…' }));
    await press(dialog.getByRole('button', { name: 'Stop' }));
    await expect(dialog.getByText('The dump was stopped. No files were kept.')).toBeVisible({
      timeout: 30_000,
    });
    await press(dialog.getByRole('button', { name: 'Close' }));
    expect(readdirSync(dir)).toEqual(['whole-dump']);

    // Hidden, then the window reloads: the dump goes on, and the sidebar still has it.
    const file = join(dir, 'kept.archive.gz');
    await answerSaveDialog(file);
    await openDump(bigRow);
    await press(dialog.getByRole('button', { name: 'Dump…' }));
    await press(dialog.getByRole('button', { name: 'Keep running and hide' }));
    await expect(dialog).toHaveCount(0);
    await page.reload();
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
            const { jobs } = await api.jobs.list({});
            return jobs.filter(({ state }) => state === 'running').length;
          }),
        { timeout: 60_000 },
      )
      .toBe(0);
    await page.reload();
    const jobs = page.getByRole('list', { name: 'Dumps' });
    await press(jobs.getByRole('button', { name: 'Dump of big ended' }));
    await expect(dialog.getByRole('status')).toHaveText('Dumped 200,000 documents.');
    await press(dialog.getByRole('button', { name: 'Close' }));
    await expect(jobs).toHaveCount(0);
    expect(existsSync(file)).toBe(true);

    // Its report was read: it does not come back after another reload.
    await page.reload();
    await expect(page.getByRole('tree', { name: 'Connections' })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
          return (await api.jobs.list({})).jobs.length;
        }),
      )
      .toBeGreaterThan(0);
    await expect(jobs).toHaveCount(0);
  } finally {
    await seed.db('dumps').dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('restores a dump by the keyboard: a new database, Replace with its name typed, and leftovers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-restore-'));
  const archive = join(dir, 'shop.archive.gz');
  const notADump = join(dir, 'notes.txt');
  writeFileSync(notADump, 'not a dump\n');
  const seed = new MongoClient(mongod.getUri());
  const source = seed.db('restores_src');
  const people = source.collection<{ _id: number; name: string }>('people');
  await people.insertMany(Array.from({ length: 50 }, (_, at) => ({ _id: at, name: `p${at}` })));
  await people.createIndex({ name: 1 }, { name: 'by_name' });
  await source.createCollection('people_view', { viewOn: 'people', pipeline: [] });
  const page = await app.firstWindow();
  const id = await saveTestConnection('Restore UI', false);
  const readOnlyId = await saveTestConnection('Restore read-only', true);
  await page.reload();
  try {
    // The dump to restore, made through the API: the dump UI has its own test.
    await answerSaveDialog(archive);
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.connect({ id: connectionId });
      const { job } = await api.dump.start({
        connectionId,
        database: 'restores_src',
        collection: null,
        form: 'archive',
        gzip: true,
      });
      if (!job) throw new Error('no dump started');
      for (;;) {
        const { report } = await api.jobs.result({ jobId: job.jobId });
        if (report) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }, id);
    expect(existsSync(archive)).toBe(true);

    const tree = page.getByRole('tree', { name: 'Connections' });
    const dialog = page.getByRole('dialog', { name: 'Restore' });
    const restoreItem = page.getByRole('menuitem', { name: /^Restore…/ });
    const openMenu = async (row: Locator) => {
      await row.focus();
      await expect(row).toBeFocused();
      await page.keyboard.press('Shift+F10');
      await expect(restoreItem).toBeVisible();
    };
    const openRestore = async (row: Locator) => {
      await openMenu(row);
      await press(restoreItem);
      await expect(dialog).toBeVisible();
    };
    const runButton = dialog.getByRole('button', { name: 'Restore', exact: true });

    // A read-only connection, and a system database, are never offered a restore.
    const readOnlyRow = tree.getByRole('treeitem', { name: /Restore read-only/ });
    await press(readOnlyRow, 'ArrowRight');
    await expect(readOnlyRow).toHaveAttribute('aria-expanded', 'true');
    await expect(tree.getByRole('treeitem', { name: /^restores_src/ })).toBeVisible();
    await openMenu(readOnlyRow);
    await expect(restoreItem).toBeDisabled();
    await expect(restoreItem).toContainText('Read-only connection');
    await page.keyboard.press('Escape');
    // The menu gives focus back to its row as it closes: wait, so it takes no later focus.
    await expect(readOnlyRow).toBeFocused();
    await press(readOnlyRow, 'ArrowLeft');
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
    }, readOnlyId);

    const connectionRow = tree.getByRole('treeitem', { name: /Restore UI/ });
    if ((await connectionRow.getAttribute('aria-expanded')) !== 'true') {
      await press(connectionRow, 'ArrowRight');
    }
    const adminRow = tree.getByRole('treeitem', { name: /^admin/ });
    await openMenu(adminRow);
    await expect(restoreItem).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(restoreItem).toHaveCount(0);
    await expect(adminRow).toBeFocused();

    // A file that is no dump is refused when it is chosen.
    await openRestore(connectionRow);
    await answerOpenDialog(notADump);
    await press(dialog.getByRole('button', { name: 'Choose dump…' }));
    await expect(dialog.getByRole('alert')).toHaveText('This file is not a dump archive.');
    await expect(dialog.getByRole('button', { name: 'Preview' })).toHaveCount(0);

    // From the connection, into a new database: nothing stored changes, so no name is asked.
    await answerOpenDialog(archive);
    await press(dialog.getByRole('button', { name: 'Choose dump…' }));
    await expect(dialog.getByText('shop.archive.gz')).toBeVisible();
    const into = dialog.getByRole('textbox', { name: 'Restore into the database' });
    await expect(into).toHaveValue('restores_src');
    await into.focus();
    await expect(into).toBeFocused();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('restores_new');
    await press(dialog.getByRole('button', { name: 'Preview' }));
    const planned = dialog.getByTestId('restore-collection');
    await expect(planned).toHaveCount(2);
    await expect(planned.filter({ hasText: /^people:/ })).toContainText('people: created');
    await expect(planned.filter({ hasText: /^people_view/ })).toContainText('(view): created');
    await expect(dialog.getByRole('textbox', { name: /^Type / })).toHaveCount(0);
    await press(runButton);
    await expect(dialog.getByRole('status')).toHaveText(
      'The restore finished: 50 documents written.',
      { timeout: 30_000 },
    );
    await press(dialog.getByRole('button', { name: 'Close' }));
    await expect(dialog).toHaveCount(0);
    const restored = seed.db('restores_new');
    expect(await restored.collection('people').countDocuments()).toBe(50);
    expect((await restored.collection('people').indexes()).map(({ name }) => name)).toContain(
      'by_name',
    );
    expect((await restored.listCollections({ name: 'people_view' }).toArray())[0]?.type).toBe(
      'view',
    );

    // Into the database it came from, replacing: the name must be typed, and an
    // unfinished restore's leftover can go too.
    await people.updateOne({ _id: 0 }, { $set: { name: 'changed' } });
    await people.insertOne({ _id: 1_000, name: 'added later' });
    await source.createCollection('kwerro-restore-0123abcd-0');
    await openRestore(tree.getByRole('treeitem', { name: /^restores_src/ }));
    await press(dialog.getByRole('button', { name: 'Choose dump…' }));
    await expect(dialog.getByRole('textbox', { name: 'Restore into the database' })).toHaveCount(0);
    await press(dialog.getByRole('checkbox', { name: /^Replace collections that exist/ }), 'Space');
    await press(dialog.getByRole('button', { name: 'Preview' }));
    await expect(planned.filter({ hasText: /^people:/ })).toContainText('people: replaced');
    const leftovers = dialog.getByRole('checkbox', { name: /^Remove 1 unfinished collections/ });
    await press(leftovers, 'Space');
    await expect(leftovers).toBeChecked();
    const typed = dialog.getByRole('textbox', {
      name: 'Type restores_src to confirm changing stored data',
    });
    await expect(runButton).toBeDisabled();
    await typed.focus();
    await expect(typed).toBeFocused();
    await page.keyboard.type('restores_sr');
    await expect(runButton).toBeDisabled();
    await page.keyboard.type('c');
    await expect(runButton).toBeEnabled();
    // Started, then the window reloads: the restore goes on, and the sidebar finds it.
    await press(runButton);
    await page.reload();
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
            const { jobs } = await api.jobs.list({});
            return jobs.filter(({ state }) => state === 'running').length;
          }),
        { timeout: 60_000 },
      )
      .toBe(0);
    const jobs = page.getByRole('list', { name: 'Dumps and restores' });
    await press(jobs.getByRole('button', { name: 'Restore into restores_src ended' }));
    await expect(dialog.getByRole('status')).toHaveText(
      'The restore finished: 50 documents written.',
    );
    await expect(
      dialog.getByTestId('restored-collection').filter({ hasText: /^people:/ }),
    ).toHaveText('people: restored · 50 written, 0 skipped, 0 failed');
    await press(dialog.getByRole('button', { name: 'Close' }));
    // The dump made above is still listed: only the restore's report was read.
    await expect(jobs.getByRole('button')).toHaveText(['Dump of restores_src ended']);
    // Read it too, so that the list does not take the tree's room in later tests.
    await press(jobs.getByRole('button', { name: 'Dump of restores_src ended' }));
    await press(page.getByRole('dialog', { name: 'Dump' }).getByRole('button', { name: 'Close' }));
    await expect(jobs).toHaveCount(0);
    expect(await people.countDocuments()).toBe(50);
    expect(await people.findOne({ _id: 0 })).toEqual({ _id: 0, name: 'p0' });
    expect(
      (await source.listCollections({}, { nameOnly: true }).toArray())
        .map(({ name }) => name)
        .filter((name) => !name.startsWith('system.'))
        .sort(),
    ).toEqual(['people', 'people_view']);
  } finally {
    await seed.db('restores_src').dropDatabase();
    await seed.db('restores_new').dropDatabase();
    await seed.close();
    await page.evaluate(
      async (ids) => {
        const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
        for (const connectionId of ids) {
          await api.connections.disconnect({ id: connectionId });
          await api.connections.delete({ id: connectionId });
        }
      },
      [id, readOnlyId],
    );
    rmSync(dir, { recursive: true, force: true });
  }
});

test('says why a tab cannot change data: read-only connections and views', async () => {
  const seed = new MongoClient(mongod.getUri());
  try {
    const edits = seed.db('edits');
    await edits.collection('items').insertOne({ name: 'first' });
    await edits.createCollection('items_view', { viewOn: 'items', pipeline: [] });
  } finally {
    await seed.close();
  }
  const page = await app.firstWindow();
  const id = await saveTestConnection('Edit E2E', true);
  await page.reload();

  const tree = page.getByRole('tree', { name: 'Connections' });
  const openCollection = async (name: string, item = name) => {
    const database = tree.getByRole('treeitem', { name: /^edits/ });
    if ((await database.getAttribute('aria-expanded')) !== 'true') await database.click();
    await tree.getByRole('treeitem', { name: item, exact: true }).click();
    await expect(
      page.getByRole('tabpanel').getByRole('heading', { name: `edits.${name}` }),
    ).toBeVisible();
  };
  await tree.getByRole('treeitem', { name: /Edit E2E/ }).dblclick();
  await openCollection('items');
  const notice = page.getByRole('tabpanel').getByRole('note');
  await expect(notice).toHaveAttribute('data-edit-notice', 'edit.off.readOnly');
  await expect(notice).toContainText('Read-only');
  // No edit actions at all: a document's context menu only copies and views.
  await page.getByRole('treeitem', { name: /^Document 1/ }).click({ button: 'right' });
  await expect(page.getByRole('menuitem')).toHaveText(['Copy document', 'View document…']);
  await page.getByRole('menuitem', { name: 'View document…' }).click();
  const viewing = page.getByRole('dialog', { name: 'View document' });
  await expect
    .poll(async () => editorText(await queryEditor(viewing, 'Document')))
    .toContain('_id');
  await expect(viewing.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await viewing.getByRole('button', { name: 'Close' }).click();
  await expect(viewing).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Insert document' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Bulk/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Import…' })).toBeDisabled();

  // A write from a script is refused before anything is sent.
  const bar = page.getByRole('tabpanel').getByRole('search', { name: 'Query' });
  await bar
    .getByRole('group', { name: 'Query editor' })
    .getByRole('button', { name: 'Script' })
    .click();
  const script = await queryEditor(bar, 'Query script');
  await typeQuery(script, 'db.items.deleteMany({})');
  await bar.getByRole('button', { name: 'Run', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Run this write?' });
  await expect(dialog.getByRole('alert')).toContainText('This connection is read-only.');
  await expect(dialog.getByRole('button', { name: /^Run deleteMany/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  const check = new MongoClient(mongod.getUri());
  try {
    expect(await check.db('edits').collection('items').countDocuments()).toBe(1);
  } finally {
    await check.close();
  }

  // Read-only switched off: the collection may be edited, the view still may not.
  await saveTestConnection('Edit E2E', false, id);
  await page.reload();
  await tree.getByRole('treeitem', { name: /Edit E2E/ }).dblclick();
  await openCollection('items_view', 'items_view View');
  await expect(notice).toHaveAttribute('data-edit-notice', 'edit.off.view');
  await expect(page.getByRole('button', { name: 'Import…' })).toBeDisabled();
  await openCollection('items');
  await expect(page.getByRole('treeitem', { name: /^name first/ })).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Import…' })).toBeEnabled();
});

test('edits a whole document, keeping its types, and never overwrites changes made meanwhile', async () => {
  const seed = new MongoClient(mongod.getUri());
  const items = seed
    .db('edits')
    .collection<{ _id: string; name: string; n: Long; score: Double }>('items');
  try {
    await items.insertOne({
      _id: 'ada',
      name: 'Ada',
      n: Long.fromNumber(5),
      score: new Double(2),
    });
    const page = await app.firstWindow();
    const panel = page.getByRole('tabpanel', { name: 'items' });
    await expect(panel.getByRole('heading', { name: 'edits.items' })).toBeVisible();
    const filter = await queryEditor(panel, 'Filter');
    await typeQuery(filter, '{ _id: "ada" }');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(panel.getByRole('treeitem', { name: /^name Ada/ })).toBeVisible();

    // Right-click a document: its editor shows every type in shell syntax.
    await panel.getByRole('treeitem', { name: /^Document 1/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit document…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit document' });
    const editor = await queryEditor(dialog, 'Document');
    await expect.poll(() => editorText(editor)).toContain('n: NumberLong("5")');
    await expect.poll(() => editorText(editor)).toContain('score: 2.0');

    await typeQuery(editor, '{ _id: "ada", name: "Augusta", n: NumberLong("5"), score: 2.0 }');
    await page.keyboard.press('ControlOrMeta+S');
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole('status').filter({ hasText: 'Document saved.' })).toBeVisible();
    // The page refreshed in place, with the tab's query kept.
    await expect(panel.getByRole('treeitem', { name: /^name Augusta/ })).toBeVisible();
    await expect.poll(() => editorText(filter)).toBe('{ _id: "ada" }');
    const saved = await items.findOne({ _id: 'ada' }, { promoteValues: false });
    expect(saved?.['n']).toBeInstanceOf(Long);
    expect(saved?.['score']).toBeInstanceOf(Double);

    // From the keyboard: Shift+F10 on a row opens the same menu.
    await panel.getByRole('treeitem', { name: /^Document 1/ }).focus();
    await page.keyboard.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Edit document…' }).click();
    const again = await queryEditor(dialog, 'Document');
    await expect.poll(() => editorText(again)).toContain('"Augusta"');
    await typeQuery(again, '{ _id: "ada", name: "Countess", n: NumberLong("5"), score: 2.0 }');
    // Someone else renames her first: nothing is overwritten.
    await items.updateOne({ _id: 'ada' }, { $set: { name: 'Lady' } });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog.getByRole('alert')).toHaveText(
      'Someone changed these fields since you opened the document. Nothing was saved.',
    );
    expect((await items.findOne({ _id: 'ada' }))?.['name']).toBe('Lady');
    await dialog.getByRole('button', { name: 'Reload, dropping my edits' }).click();
    const reloaded = await queryEditor(dialog, 'Document');
    await expect.poll(() => editorText(reloaded)).toContain('"Lady"');

    // A new _id needs its own confirmation, then replaces the document.
    await typeQuery(reloaded, '{ _id: "lovelace", name: "Lady", n: NumberLong("5"), score: 2.0 }');
    await dialog.getByRole('button', { name: 'Save' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Change the _id?' });
    await confirm.getByRole('button', { name: 'Change _id' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await items.countDocuments({ _id: 'ada' })).toBe(0);
    expect(await items.findOne({ _id: 'lovelace' })).toMatchObject({ name: 'Lady' });
  } finally {
    await seed.close();
  }
});

test('edits values, types and fields in place, staged until saved', async () => {
  const seed = new MongoClient(mongod.getUri());
  const items = seed.db('edits').collection<{ _id: string } & Record<string, unknown>>('items');
  try {
    await items.insertOne({
      _id: 'grace',
      name: 'Grace',
      year: 1906,
      tags: ['navy'],
      address: { city: 'New York' },
    });
    const page = await app.firstWindow();
    const panel = page.getByRole('tabpanel', { name: 'items' });
    const filter = await queryEditor(panel, 'Filter');
    await typeQuery(filter, '{ _id: "grace" }');
    await page.keyboard.press('ControlOrMeta+Enter');
    const tree = panel.getByRole('tree', { name: 'Documents as a tree' });
    await expect(tree.getByRole('treeitem', { name: /^name Grace/ })).toBeVisible();
    const valueBox = tree.getByRole('textbox', { name: 'Value' });

    // Double-click a value, type, Enter.
    await tree.getByRole('treeitem', { name: /^name Grace/ }).dblclick();
    await valueBox.fill('Grace Hopper');
    await valueBox.press('Enter');
    await expect(tree.getByRole('treeitem', { name: /^name Grace Hopper String/ })).toBeVisible();

    // F2 from the keyboard, and a new type.
    await tree.getByRole('treeitem', { name: /^year 1906/ }).focus();
    await page.keyboard.press('F2');
    await tree.getByRole('combobox', { name: 'Type' }).selectOption('int64');
    await valueBox.press('Enter');
    await expect(tree.getByRole('treeitem', { name: /^year 1906 Int64/ })).toBeFocused();

    // Delete removes a field; the context menu renames one.
    await tree.getByRole('treeitem', { name: /^tags/ }).focus();
    await page.keyboard.press('Delete');
    await expect(tree.getByRole('treeitem', { name: /^tags/ })).toHaveCount(0);
    await tree.getByRole('treeitem', { name: /^address/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename field' }).click();
    const nameBox = tree.getByRole('textbox', { name: 'Field name' });
    await nameBox.fill('home');
    await nameBox.press('Enter');
    await expect(tree.getByRole('treeitem', { name: /^home/ })).toBeVisible();

    // A new field with its type, from the document's menu.
    await tree.getByRole('treeitem', { name: /^Document 1/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Add field…' }).click();
    const add = page.getByRole('dialog', { name: 'Add a field' });
    await add.getByRole('textbox', { name: 'Field name' }).fill('born');
    await add.getByRole('combobox', { name: 'Type' }).selectOption('date');
    await add.getByRole('textbox', { name: 'Value' }).fill('1906-12-09');
    await add.getByRole('button', { name: 'Add' }).click();
    await expect(
      tree.getByRole('treeitem', { name: /^born 1906-12-09T00:00:00.000Z Date/ }),
    ).toBeVisible();

    // Nothing reaches the server until Save.
    const strip = panel.getByRole('region', { name: 'Unsaved changes' });
    await expect(strip).toContainText('1 document has unsaved changes.');
    expect(await items.findOne({ _id: 'grace' })).toMatchObject({ name: 'Grace', year: 1906 });

    await tree.getByRole('treeitem', { name: /^Document 1/ }).focus();
    await page.keyboard.press('ControlOrMeta+S');
    await expect(strip).toHaveCount(0);
    await expect(panel.getByRole('status').filter({ hasText: 'Document saved.' })).toBeVisible();
    const saved = await items.findOne({ _id: 'grace' }, { promoteValues: false });
    expect(saved).toMatchObject({
      name: 'Grace Hopper',
      home: { city: 'New York' },
      born: new Date('1906-12-09T00:00:00Z'),
    });
    expect(saved?.['year']).toBeInstanceOf(Long);
    expect(saved).not.toHaveProperty('tags');

    // In the table: a double-clicked cell, then Discard all.
    await panel.getByRole('button', { name: 'Table', exact: true }).click();
    const table = panel.getByRole('grid', { name: 'Documents as a table' });
    await table.getByRole('gridcell', { name: 'Grace Hopper' }).dblclick();
    await table.getByRole('textbox', { name: 'Value' }).fill('Amazing Grace');
    await table.getByRole('textbox', { name: 'Value' }).press('Enter');
    await expect(table.getByRole('gridcell', { name: 'Amazing Grace' })).toBeVisible();
    await strip.getByRole('button', { name: 'Discard all' }).click();
    await expect(table.getByRole('gridcell', { name: 'Grace Hopper' })).toBeVisible();
    expect((await items.findOne({ _id: 'grace' }))?.['name']).toBe('Grace Hopper');

    // By the keyboard: arrows move between cells, Enter edits and gives focus back,
    // Shift+F10 opens the row's menu.
    const grace = table.getByRole('gridcell', { name: 'Grace Hopper' });
    await grace.focus();
    await expect(grace).toBeFocused();
    await expect(grace).toHaveAttribute('tabindex', '0');
    await page.keyboard.press('ArrowLeft');
    await expect(grace).toHaveAttribute('tabindex', '-1');
    await page.keyboard.press('ArrowRight');
    await expect(grace).toBeFocused();
    await page.keyboard.press('Enter');
    const value = table.getByRole('textbox', { name: 'Value' });
    await expect(value).toBeFocused();
    await value.fill('Keyboard Grace');
    await page.keyboard.press('Enter');
    const edited = table.getByRole('gridcell', { name: 'Keyboard Grace' });
    await expect(edited).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await strip.getByRole('button', { name: 'Discard all' }).click();
    await expect(table.getByRole('gridcell', { name: 'Grace Hopper' })).toBeVisible();
    await panel.getByRole('button', { name: 'Tree', exact: true }).click();
  } finally {
    await seed.close();
  }
});

test('inserts, clones and deletes documents, each confirmed', async () => {
  const seed = new MongoClient(mongod.getUri());
  const items = seed.db('edits').collection('items');
  try {
    const page = await app.firstWindow();
    const panel = page.getByRole('tabpanel', { name: 'items' });
    const tree = panel.getByRole('tree', { name: 'Documents as a tree' });
    const range = panel.getByTestId('page-range');
    const notice = (text: string) => panel.getByRole('status').filter({ hasText: text });
    await typeQuery(await queryEditor(panel, 'Filter'), '{ kind: "copy" }');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(panel.getByText('No documents match this query.')).toBeVisible();

    // A new document, typed from scratch: it gets an ObjectId.
    await panel.getByRole('button', { name: 'Insert document' }).click();
    const dialog = page.getByRole('dialog', { name: 'Insert a document' });
    const editor = await queryEditor(dialog, 'Document');
    await page.keyboard.type('kind: "copy", n: NumberLong("3")');
    await expect.poll(() => editorText(editor)).toContain('kind: "copy", n: NumberLong("3")');
    await page.keyboard.press('ControlOrMeta+S');
    await expect(dialog).toHaveCount(0);
    await expect(notice('Document inserted.')).toBeVisible();
    await expect(range).toHaveText('1–1 of 1');
    const inserted = await items.findOne({ kind: 'copy' }, { promoteValues: false });
    expect(inserted?.['n']).toBeInstanceOf(Long);
    expect(inserted?._id.constructor.name).toBe('ObjectId');

    // A clone starts as the document without its _id.
    await tree.getByRole('treeitem', { name: /^Document 1/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Clone document…' }).click();
    const clone = page.getByRole('dialog', { name: 'Clone a document' });
    const copy = await queryEditor(clone, 'Document');
    await expect.poll(() => editorText(copy)).toContain('kind: "copy"');
    expect(await editorText(copy)).not.toContain('_id');
    await clone.getByRole('button', { name: 'Insert' }).click();
    await expect(clone).toHaveCount(0);
    await expect(range).toHaveText('1–2 of 2');

    // Delete asks first, from the keyboard or the menu.
    await tree.getByRole('treeitem', { name: /^Document 1/ }).focus();
    await page.keyboard.press('Delete');
    const confirm = page.getByRole('alertdialog', { name: 'Delete this document?' });
    await expect(confirm).toContainText('from items');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    // Focus returns to the row, so the keyboard can carry on.
    await expect(tree.getByRole('treeitem', { name: /^Document 1/ })).toBeFocused();
    expect(await items.countDocuments({ kind: 'copy' })).toBe(2);
    await page.keyboard.press('Delete');
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(notice('Document deleted.')).toBeVisible();
    await expect(range).toHaveText('1–1 of 1');
    await tree.getByRole('treeitem', { name: /^Document 1/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete document…' }).click();
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(panel.getByText('No documents match this query.')).toBeVisible();
    expect(await items.countDocuments({ kind: 'copy' })).toBe(0);
  } finally {
    await seed.close();
  }
});

test('updates and deletes what a query selects, after a preview and confirmation', async () => {
  const seed = new MongoClient(mongod.getUri());
  const items = seed.db('edits').collection('items');
  try {
    await items.insertMany(Array.from({ length: 6 }, (_, n) => ({ kind: 'bulk', n })));
    const page = await app.firstWindow();
    const panel = page.getByRole('tabpanel', { name: 'items' });
    const filter = await queryEditor(panel, 'Filter');
    await typeQuery(filter, '{ kind: "bulk" }');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(panel.getByTestId('page-range')).toHaveText('1–6 of 6');

    // Update: compose, preview (count and samples), run.
    await panel.getByRole('button', { name: /^Bulk/ }).click();
    await page.getByRole('menuitem', { name: 'Update matching documents…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Update matching documents' });
    await expect(dialog).toContainText('{ kind: "bulk" }');
    await typeQuery(await queryEditor(dialog, 'Update'), '{ $set: { done: true } }');
    await dialog.getByRole('button', { name: 'Preview' }).click();
    const preview = dialog.getByTestId('bulk-preview');
    await expect(preview).toContainText('This matches 6 documents.');
    await expect(preview.getByRole('listitem')).toHaveCount(5);
    await expect(preview).toContainText('Bulk changes cannot be undone.');
    expect(await items.countDocuments({ done: true })).toBe(0);
    await dialog.getByRole('button', { name: 'Update them' }).click();
    await expect(dialog).toContainText('Matched 6 documents and updated 6.');
    await dialog.getByRole('button', { name: 'Close' }).click();
    expect(await items.countDocuments({ done: true })).toBe(6);

    // Delete every document: the collection name must be typed first.
    await typeQuery(filter, '');
    await page.keyboard.press('ControlOrMeta+Enter');
    await panel.getByRole('button', { name: /^Bulk/ }).click();
    await page.getByRole('menuitem', { name: 'Delete matching documents…' }).click();
    const remove = page.getByRole('dialog', { name: 'Delete matching documents' });
    await expect(remove).toContainText('every document in items');
    const run = remove.getByRole('button', { name: 'Delete them' });
    await expect(run).toBeDisabled();
    await remove.getByRole('textbox', { name: /Type items to confirm/ }).fill('items');
    await run.click();
    await expect(remove).toContainText(/Deleted \d+ documents\./);
    await remove.getByRole('button', { name: 'Close' }).click();
    expect(await items.countDocuments()).toBe(0);
    await expect(panel.getByText('This collection has no documents.')).toBeVisible();
  } finally {
    await seed.close();
  }
});

test('undoes single-document changes this session, unless the document changed since', async () => {
  const seed = new MongoClient(mongod.getUri());
  const items = seed.db('edits').collection<{ _id: string; name: string }>('items');
  try {
    await items.insertOne({ _id: 'u1', name: 'Ada' });
    const page = await app.firstWindow();
    const panel = page.getByRole('tabpanel', { name: 'items' });
    const tree = panel.getByRole('tree', { name: 'Documents as a tree' });
    const status = panel.getByRole('status').filter({ hasText: /\./ });
    await typeQuery(await queryEditor(panel, 'Filter'), '{ _id: "u1" }');
    await page.keyboard.press('ControlOrMeta+Enter');
    const rename = async (name: string) => {
      await tree.getByRole('treeitem', { name: /^name / }).dblclick();
      await tree.getByRole('textbox', { name: 'Value' }).fill(name);
      await tree.getByRole('textbox', { name: 'Value' }).press('Enter');
    };

    // Undo right after a save, from the notice.
    await rename('Augusta');
    await tree.getByRole('treeitem', { name: /^Document 1/ }).focus();
    await page.keyboard.press('ControlOrMeta+S');
    await expect(status.filter({ hasText: 'Document saved.' })).toBeVisible();
    await status.getByRole('button', { name: 'Undo' }).click();
    await expect(status.filter({ hasText: 'Change undone.' })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /^name Ada/ })).toBeVisible();
    expect((await items.findOne({ _id: 'u1' }))?.name).toBe('Ada');

    // A deleted document comes back from the Changes list.
    await tree.getByRole('treeitem', { name: /^Document 1/ }).focus();
    await page.keyboard.press('Delete');
    await page
      .getByRole('alertdialog', { name: 'Delete this document?' })
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(status.filter({ hasText: 'Document deleted.' })).toBeVisible();
    expect(await items.countDocuments({ _id: 'u1' })).toBe(0);
    await panel.getByRole('button', { name: 'Changes' }).click();
    const changes = page.getByRole('dialog', { name: 'Changes this session' });
    await changes.getByRole('button', { name: 'Undo: Deleted items "u1"' }).click();
    await expect(status.filter({ hasText: 'Change undone.' })).toBeVisible();
    expect(await items.findOne({ _id: 'u1' })).toEqual({ _id: 'u1', name: 'Ada' });
    await page.keyboard.press('Escape');

    // Changed since: undo refuses and leaves the newer value.
    await rename('Countess');
    await tree.getByRole('treeitem', { name: /^Document 1/ }).focus();
    await page.keyboard.press('ControlOrMeta+S');
    await expect(status.filter({ hasText: 'Document saved.' })).toBeVisible();
    await items.updateOne({ _id: 'u1' }, { $set: { name: 'Lady' } });
    await status.getByRole('button', { name: 'Undo' }).click();
    await expect(
      status.filter({ hasText: 'Not undone: the document changed since. Nothing was written.' }),
    ).toBeVisible();
    expect((await items.findOne({ _id: 'u1' }))?.name).toBe('Lady');

    // Closing a tab with unsaved changes asks first.
    await page.reload();
    await page
      .getByRole('tree', { name: 'Connections' })
      .getByRole('treeitem', { name: /Edit E2E/ })
      .dblclick();
    const database = page.getByRole('treeitem', { name: /^edits/ });
    if ((await database.getAttribute('aria-expanded')) !== 'true') await database.click();
    await page.getByRole('treeitem', { name: 'items', exact: true }).click();
    await expect(tree.getByRole('treeitem', { name: /^name Lady/ })).toBeVisible();
    await rename('Unsaved');
    const tabs = page.getByRole('tablist', { name: 'Open collections' });
    await tabs.getByRole('button', { name: 'Close items' }).click();
    const ask = page.getByRole('alertdialog', { name: 'Close items with unsaved changes?' });
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(tabs.getByRole('tab', { name: 'items' })).toBeVisible();
    await tabs.getByRole('button', { name: 'Close items' }).click();
    await ask.getByRole('button', { name: 'Close and discard' }).click();
    await expect(tabs.getByRole('tab', { name: 'items' })).toHaveCount(0);
    expect((await items.findOne({ _id: 'u1' }))?.name).toBe('Lady');
  } finally {
    await seed.close();
  }
});

/** The shell's input editor, once Monaco has loaded in it. */
async function shellInput(scope: Locator): Promise<Locator> {
  const input = scope.locator('[data-shell-input="Shell input"]');
  await expect(input.locator('.monaco-editor')).toBeVisible();
  return input;
}

/** Presses a key that closes the page's window, which cuts the press short. */
async function pressAndClose(page: Page, key: string): Promise<void> {
  const closed = page.waitForEvent('close');
  await page.keyboard.press(key).catch(() => undefined);
  await closed;
}

/** Types into the shell input and presses Enter, once it has focus. */
async function enterInput(input: Locator, text: string): Promise<void> {
  await expect(input.locator('.monaco-editor')).toHaveClass(/\bfocused\b/);
  const page = input.page();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

test('runs JavaScript in a shell tab, with history, Clear, Restart and Stop', async () => {
  const page = await app.firstWindow();
  await saveTestConnection('Shell E2E', false);
  await page.reload();
  const tree = page.getByRole('tree', { name: 'Connections' });
  const tabs = page.getByRole('tablist', { name: 'Open collections' });
  const connection = tree.getByRole('treeitem', { name: /Shell E2E/ });
  await connection.dblclick();
  await expect(connection).toHaveAttribute('aria-expanded', 'true');

  // From the keyboard, a database's context menu opens a shell on it.
  const shop = tree.getByRole('treeitem', { name: /^shop/ });
  await shop.focus();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Open shell' }).click();
  const shellTab = tabs.getByRole('tab', { name: 'Shell: shop' });
  await expect(shellTab).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByRole('tabpanel');
  const status = panel.getByTestId('shell-status');
  await expect(status).toHaveText('Ready');
  const input = await shellInput(panel);
  const entries = panel.getByRole('log', { name: 'Shell output' }).getByTestId('shell-entry');

  // Variables carry over from one input to the next.
  await enterInput(input, 'let a = 40');
  await expect(entries).toHaveCount(1);
  await expect.poll(() => editorText(input)).toBe('');
  await enterInput(input, 'a + 2');
  await expect(entries.nth(1).getByTestId('shell-value')).toHaveText('42');
  await expect(entries.nth(1)).toContainText('Int32');

  // Enter in an open input starts a new line; Ctrl/Cmd+Enter runs it.
  await enterInput(input, '[1, 2,');
  await page.keyboard.type('3');
  await expect(entries).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(2).getByTestId('values-view')).toContainText('3');

  // Printed lines, documents in the tree view, and errors with their line.
  await enterInput(input, 'for (let i = 0; i < 3; i++) print("line " + i)');
  await expect(entries.nth(3).getByTestId('shell-print')).toHaveText('line 0\nline 1\nline 2');
  await enterInput(input, '[{ name: "Ada" }, { name: "Lin" }]');
  await expect(entries.nth(4)).toContainText('2 documents');
  await expect(entries.nth(4).getByRole('treeitem', { name: /^name Lin/ })).toBeVisible();
  await enterInput(input, 'nope()');
  await expect(entries.nth(5).getByRole('alert')).toContainText('ReferenceError');

  // Up and Down walk the inputs run, newest first, back to what was typed.
  await input.click();
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => editorText(input)).toBe('nope()');
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => editorText(input)).toBe('[{ name: "Ada" }, { name: "Lin" }]');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => editorText(input)).toBe('');

  // The history picker lists what was kept, and puts a pick in the input.
  await panel.getByRole('button', { name: 'History' }).click();
  const history = page.getByRole('dialog', { name: 'History' });
  await expect(history.getByRole('listitem').first()).toContainText('nope()');
  await history.getByRole('button', { name: /^let a = 40/ }).click();
  await expect(history).toBeHidden();
  await expect.poll(() => editorText(input)).toBe('let a = 40');

  // Completion offers the database's collections after `db.`, then the collection's methods.
  await input.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('db.pag');
  await page.keyboard.press('Control+Space');
  // By class, not role: Monaco's suggestion rows are `listitem` on Windows and `option` elsewhere.
  const suggestion = (label: string) =>
    page.locator('.suggest-widget .monaco-list-row', { hasText: label }).first();
  await expect(suggestion('paged')).toBeVisible();
  // Enter takes the suggestion; it does not run the input.
  await page.keyboard.press('Enter');
  await expect.poll(() => editorText(input)).toBe('db.paged');
  await page.keyboard.type('.countD');
  await expect(suggestion('countDocuments')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(entries).toHaveCount(6);
  // A syntax error is marked as typing pauses; nothing runs.
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('let broken = ;');
  await expect(input.locator('.squiggly-error')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await expect(input.locator('.squiggly-error')).toHaveCount(0);

  // Clear empties the output; `cls` does too.
  await panel.getByRole('button', { name: 'Clear output' }).click();
  await expect(entries).toHaveCount(0);
  await input.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await enterInput(input, 'a');
  await expect(entries).toHaveCount(1);
  await enterInput(input, 'cls');
  await expect(entries).toHaveCount(0);

  // Stop ends a busy loop and keeps the variables.
  await enterInput(input, 'while (true);');
  await expect(status).toHaveText('Running…');
  await panel.getByRole('button', { name: 'Stop' }).click();
  await expect(entries.first()).toContainText('Stopped.');
  await expect(status).toHaveText('Ready');
  await input.click();
  await enterInput(input, 'a');
  await expect(entries.nth(1).getByTestId('shell-value')).toHaveText('40');

  // Stop also ends what the input runs on the server, rather than leaving it to its limit.
  await enterInput(input, 'db.paged.find({ $where: "sleep(500) || true" }).toArray()');
  await expect(status).toHaveText('Running…');
  await panel.getByRole('button', { name: 'Stop' }).click();
  await expect(entries.nth(2)).toContainText('Stopped.');
  await expect(status).toHaveText('Ready');
  await input.click();
  // The kill is asynchronous: ask the server until the read is gone, for at most 3 s.
  await enterInput(
    input,
    'let n = 1; const until = Date.now() + 3000; while (n && Date.now() < until) n = db.currentOp().inprog.filter((op) => op.command?.find === "paged").length; n',
  );
  await expect(entries.nth(3).getByTestId('shell-value')).toHaveText('0');

  // Restart starts a new shell: the variables are gone.
  await panel.getByRole('button', { name: 'Restart shell' }).first().click();
  await expect(panel.getByText('The shell restarted. Its variables are gone.')).toBeVisible();
  await expect(status).toHaveText('Ready');
  await input.click();
  await enterInput(input, 'typeof a');
  await expect(entries.last().getByTestId('shell-value')).toHaveText('undefined');

  // Reads go through main: a cursor shows 20 documents, and `it` goes on with it.
  await enterInput(input, 'db.paged.find({}, { _id: 0, n: 1 }).sort({ n: 1 })');
  await expect(entries.last()).toContainText('20 documents');
  await expect(entries.last().getByTestId('shell-more')).toHaveText('Type it for more.');
  await expect(entries.last().getByRole('treeitem', { name: /^n 0\b/ })).toBeVisible();
  await enterInput(input, 'it');
  await expect(entries.last().getByRole('treeitem', { name: /^n 20\b/ })).toBeVisible();
  await enterInput(
    input,
    'db.paged.find({ n: { $lt: 3 } }).sort({ n: 1 }).forEach((d) => print(d.label))',
  );
  await expect(entries.last().getByTestId('shell-print')).toHaveText('item 0\nitem 1\nitem 2');

  // `use` switches the shell's database, and its tab follows.
  await enterInput(input, 'use edits');
  await expect(tabs.getByRole('tab', { name: 'Shell: edits' })).toBeVisible();
  await enterInput(input, 'use shop');
  await expect(shellTab).toBeVisible();

  // Writes run at once; a destructive one waits for the name typed, and Cancel stops the input.
  const check = new MongoClient(mongod.getUri());
  try {
    const written = check.db('shop').collection('shell_e2e');
    await input.click();
    await enterInput(input, 'db.shell_e2e.insertOne({ _id: 1, n: 1 })');
    await expect(entries.last()).toContainText('acknowledged');
    expect(await written.countDocuments()).toBe(1);

    await input.click();
    await enterInput(input, 'db.shell_e2e.drop()');
    const confirm = page.getByRole('dialog', { name: 'Run this write?' });
    await expect(confirm).toContainText('shell_e2e');
    const run = confirm.getByRole('button', { name: 'Run drop' });
    await expect(run).toBeDisabled();
    await confirm.getByRole('textbox').fill('shell_e2e');
    await run.click();
    await expect(confirm).toBeHidden();
    await expect(entries.last().getByTestId('shell-value')).toHaveText('true');
    expect(await check.db('shop').listCollections({ name: 'shell_e2e' }).toArray()).toEqual([]);

    await input.click();
    await enterInput(input, 'db.shell_e2e.insertOne({ _id: 2 }); db.shell_e2e.deleteMany({})');
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(entries.last()).toContainText('You cancelled the write');
    await expect(status).toHaveText('Ready');
    expect(await written.countDocuments()).toBe(1);
    await written.drop();

    // Dropping a user waits for its name typed; Cancel leaves it there.
    const users = async () =>
      ((await check.db('shop').command({ usersInfo: 'e2e_ann' })) as { users: unknown[] }).users;
    await check.db('shop').command({ createUser: 'e2e_ann', pwd: 'not-a-secret', roles: [] });
    await input.click();
    await enterInput(input, 'db.dropUser("e2e_ann")');
    await expect(confirm).toContainText('Drops the user e2e_ann from shop.');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(entries.last()).toContainText('You cancelled the write');
    await expect(status).toHaveText('Ready');
    expect(await users()).toHaveLength(1);

    await input.click();
    await enterInput(input, 'db.dropUser("e2e_ann")');
    const runDrop = confirm.getByRole('button', { name: 'Run dropUser' });
    await expect(runDrop).toBeDisabled();
    await confirm.getByLabel('Type the name, e2e_ann, to confirm').fill('e2e_ann');
    await runDrop.click();
    await expect(confirm).toBeHidden();
    await expect(status).toHaveText('Ready');
    expect(await users()).toEqual([]);

    // passwordPrompt() asks in a window of its own; the shell gets only a stand-in.
    await input.click();
    const answered = app.waitForEvent('window');
    await enterInput(input, 'print(passwordPrompt())');
    const prompt = await answered;
    await expect(prompt.getByLabel('Password')).toBeFocused();
    await expect(status).toHaveText('Running…');
    await prompt.keyboard.type('not-a-secret');
    await pressAndClose(prompt, 'Enter');
    await expect(entries.last().getByTestId('shell-print')).toHaveText('[password]');
    await expect(status).toHaveText('Ready');
    await expect.poll(() => app.windows().length).toBe(1);

    // Escape cancels it, which stops the input.
    await input.click();
    const cancelled = app.waitForEvent('window');
    await enterInput(input, 'passwordPrompt()');
    const toCancel = await cancelled;
    await expect(toCancel.getByLabel('Password')).toBeFocused();
    await pressAndClose(toCancel, 'Escape');
    await expect(entries.last()).toContainText('Stopped.');
    await expect(status).toHaveText('Ready');
    await expect.poll(() => app.windows().length).toBe(1);

    // Stop in the main window closes it.
    await input.click();
    const stopped = app.waitForEvent('window');
    await enterInput(input, 'passwordPrompt()');
    const toStop = await stopped;
    await expect(toStop.getByLabel('Password')).toBeFocused();
    await panel.getByRole('button', { name: 'Stop' }).click();
    await expect(entries.last()).toContainText('Stopped.');
    await expect(status).toHaveText('Ready');
    await expect.poll(() => app.windows().length).toBe(1);
  } finally {
    await check.close();
  }

  // A second shell on the same database, from the tab strip.
  await page.getByRole('button', { name: 'Open a shell on shop' }).click();
  await expect(tabs.getByRole('tab', { name: 'Shell: shop' })).toHaveCount(2);
  await expect(page.getByRole('tabpanel').getByTestId('shell-status')).toHaveText('Ready');
  await tabs.getByRole('button', { name: 'Close Shell: shop' }).last().click();
  await expect(tabs.getByRole('tab', { name: 'Shell: shop' })).toHaveCount(1);

  // Disconnecting ends the shell; after connecting again, Restart brings it back.
  await shellTab.click();
  await connection.click();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await shellTab.click();
  await expect(status).toHaveText('Closed');
  await expect(panel.getByRole('alert')).toContainText('The connection closed');
  await connection.dblclick();
  await expect(shop).toBeVisible();
  await shellTab.click();
  await panel.getByRole('alert').getByRole('button', { name: 'Restart shell' }).click();
  await expect(status).toHaveText('Ready');

  await tabs.getByRole('button', { name: 'Close Shell: shop' }).click();
  await expect(tabs.getByRole('tab', { name: 'Shell: shop' })).toHaveCount(0);
});

/** The files under `dir` that hold `text`, in UTF-8 or UTF-16; a file another process has locked is skipped. */
function filesHolding(dir: string, text: string): string[] {
  const forms = [Buffer.from(text, 'utf8'), Buffer.from(text, 'utf16le')];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => {
      try {
        const held = readFileSync(file);
        return forms.some((form) => held.includes(form));
      } catch {
        return false;
      }
    });
}

test('takes a password in its own window, and it reaches only the server', async () => {
  const PROMPTED = 'e2e-Prompted-Pa55-first';
  const CHANGED = 'e2e-Prompted-Pa55-second';
  const TYPED = 'e2e-Typed-Pa55';
  const page = await app.firstWindow();
  const check = new MongoClient(mongod.getUri());
  await check.connect();

  // What the app logs, and every event main pushes to the main window.
  const logged: string[] = [];
  const onLog = (chunk: Buffer) => logged.push(chunk.toString());
  app.process().stderr?.on('data', onLog);
  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find((window) => !window.getParentWindow());
    const contents = main?.webContents as Electron.WebContents;
    const pushed: string[] = [];
    const send = contents.send.bind(contents);
    contents.send = (channel: string, ...args: unknown[]) => {
      pushed.push(JSON.stringify([channel, args]));
      send(channel, ...args);
    };
    (globalThis as unknown as { pushed: string[] }).pushed = pushed;
  });
  const pushed = () =>
    app.evaluate(() => (globalThis as unknown as { pushed: string[] }).pushed.join('\n'));

  const signIn = async (user: string, password: string): Promise<void> => {
    const uri = new URL(mongod.getUri());
    uri.username = user;
    uri.password = password;
    uri.searchParams.set('authSource', 'e2e_users');
    const signedIn = new MongoClient(uri.href, { serverSelectionTimeoutMS: 2_000 });
    try {
      await signedIn.connect();
      await signedIn.db('e2e_users').command({ ping: 1 });
    } finally {
      await signedIn.close();
    }
  };

  try {
    await check
      .db('e2e_users')
      .collection('seed')
      .insertOne({ _id: 1 } as never);
    await saveTestConnection('Users E2E', false);
    await page.reload();
    const tree = page.getByRole('tree', { name: 'Connections' });
    const connection = tree.getByRole('treeitem', { name: /Users E2E/ });
    await connection.dblclick();
    await expect(connection).toHaveAttribute('aria-expanded', 'true');
    const database = tree.getByRole('treeitem', { name: /^e2e_users/ });
    await database.focus();
    await page.keyboard.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Open shell' }).click();
    const panel = page.getByRole('tabpanel');
    const status = panel.getByTestId('shell-status');
    await expect(status).toHaveText('Ready');
    const input = await shellInput(panel);
    const entries = panel.getByRole('log', { name: 'Shell output' }).getByTestId('shell-entry');

    const answerPrompt = async (code: string, password: string): Promise<void> => {
      await input.click();
      const opened = app.waitForEvent('window');
      await enterInput(input, code);
      const prompt = await opened;
      await expect(prompt.getByLabel('Password')).toBeFocused();
      await prompt.keyboard.type(password);
      await pressAndClose(prompt, 'Enter');
      await expect(status).toHaveText('Ready');
      await expect.poll(() => app.windows().length).toBe(1);
    };

    // A new user signs in with what was typed in the window, and nothing else.
    const create = 'db.createUser({ user: "e2e_bob", pwd: passwordPrompt(), roles: ["read"] })';
    await answerPrompt(create, PROMPTED);
    await expect(entries.last()).toContainText('ok');
    await signIn('e2e_bob', PROMPTED);
    await expect(signIn('e2e_bob', 'the wrong one')).rejects.toThrow();
    await expect(signIn('e2e_bob', '[password]')).rejects.toThrow();

    // Changing it ends the old one.
    const change = 'db.changeUserPassword("e2e_bob", passwordPrompt())';
    await answerPrompt(change, CHANGED);
    await signIn('e2e_bob', CHANGED);
    await expect(signIn('e2e_bob', PROMPTED)).rejects.toThrow();

    // A password typed into the input is refused, and Up does not bring it back.
    await input.click();
    await enterInput(input, `db.updateUser("e2e_bob", { pwd: "${TYPED}" })`);
    await expect(entries.last().getByRole('alert')).toContainText('passwordPrompt()');
    await expect(status).toHaveText('Ready');
    await signIn('e2e_bob', CHANGED);
    await input.click();
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => editorText(input)).toBe(change);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => editorText(input)).toBe('');

    // The inputs that ask are kept, and nothing of what was typed is anywhere.
    const history = join(userDataDir, 'shell-history.json');
    await expect.poll(() => readFileSync(history, 'utf8')).toContain('changeUserPassword');
    for (const secret of [PROMPTED, CHANGED]) {
      expect(await page.content()).not.toContain(secret);
      expect(await pushed()).not.toContain(secret);
    }
    for (const secret of [PROMPTED, CHANGED, TYPED]) {
      expect(logged.join('')).not.toContain(secret);
      expect(filesHolding(userDataDir, secret)).toEqual([]);
    }
    expect(filesHolding(userDataDir, 'changeUserPassword')).toContain(history);
    expect(logged.join('')).toContain('edit.user_command_done');
    expect(await pushed()).toContain('shell:status');

    await page
      .getByRole('tablist', { name: 'Open collections' })
      .getByRole('button', { name: 'Close Shell: e2e_users' })
      .click();
  } finally {
    app.process().stderr?.off('data', onLog);
    await check.db('e2e_users').command({ dropAllUsersFromDatabase: 1 });
    await check.db('e2e_users').dropDatabase();
    await check.close();
  }
});

test('AWS IAM: the bundled SDK finds credentials for each source', async () => {
  const page = await app.firstWindow();
  const port = Number(new URL(mongod.getUri()).port);
  const codes = await page.evaluate(async (port) => {
    const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
    const sources = [
      { source: 'default' },
      { source: 'profile', profile: 'kwerro-e2e-keys' },
      { source: 'profile', profile: 'kwerro-e2e-missing' },
      { source: 'profile', profile: 'kwerro-e2e-sso' },
    ] as const;
    const results = [];
    for (const aws of sources) {
      const result = await api.connections.test({
        testId: crypto.randomUUID(),
        profile: {
          name: 'AWS',
          folder: '',
          color: 'none',
          readOnly: false,
          editorMode: 'form',
          connection: {
            scheme: 'mongodb',
            hosts: [{ host: '127.0.0.1', port }],
            auth: { mechanism: 'MONGODB-AWS', aws },
            tls: { mode: 'default', allowInvalidCertificates: false, allowInvalidHostnames: false },
            options: [],
          },
        },
        secrets: {},
      });
      results.push(result.ok ? 'ok' : result.error.code);
    }
    return results;
  }, port);
  // Found credentials reach the server, which (being a community server) refuses the mechanism.
  expect(codes).toEqual([
    'AUTH_MECHANISM_UNAVAILABLE',
    'AUTH_MECHANISM_UNAVAILABLE',
    'AWS_CREDENTIALS_NOT_FOUND',
    'AWS_SSO_LOGIN_REQUIRED',
  ]);
});

test('Kerberos: the native module loads in Electron and reaches the GSSAPI library', async () => {
  const page = await app.firstWindow();
  const port = Number(new URL(mongod.getUri()).port);
  const { support, code } = await page.evaluate(async (port) => {
    const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
    const result = await api.connections.test({
      testId: crypto.randomUUID(),
      profile: {
        name: 'Kerberos',
        folder: '',
        color: 'none',
        readOnly: false,
        editorMode: 'form',
        connection: {
          scheme: 'mongodb',
          hosts: [{ host: '127.0.0.1', port }],
          auth: { mechanism: 'GSSAPI', username: 'alice@KWERRO.TEST' },
          tls: { mode: 'default', allowInvalidCertificates: false, allowInvalidHostnames: false },
          options: [],
        },
      },
      secrets: {},
    });
    return {
      support: await api.connections.authSupport(),
      code: result.ok ? 'ok' : result.error.code,
    };
  }, port);
  expect(support.kerberos).toEqual({
    available: true,
    passwordSignIn: process.platform === 'win32',
  });
  // With no ticket the library refuses before any sign-in message reaches the server.
  expect(code).toBe('KERBEROS_FAILED');
});

test('sets up AWS IAM and Kerberos in the editor', async () => {
  const page = await app.firstWindow();
  const port = String(new URL(mongod.getUri()).port);
  const newConnection = async (name: string) => {
    await page.getByRole('button', { name: 'New connection' }).first().click();
    const editor = page.getByRole('dialog', { name: 'New connection' });
    await editor.getByLabel('Name', { exact: true }).fill(name);
    await editor.getByLabel('Host', { exact: true }).fill('127.0.0.1');
    await editor.getByLabel('Port', { exact: true }).fill(port);
    await editor.getByRole('tab', { name: 'Authentication' }).click();
    return editor;
  };

  // AWS IAM with a named profile, which survives a trip through the connection string.
  let editor = await newConnection('AWS UI');
  await editor.getByLabel('Method').selectOption('MONGODB-AWS');
  await choose(editor, 'Named profile');
  await editor.getByLabel('Profile name').fill('kwerro-e2e-keys');
  await choose(editor, 'Connection string');
  await expect(editor.getByText(/kept from Form mode/)).toBeVisible();
  await choose(editor, 'Form');
  await editor.getByRole('tab', { name: 'Authentication' }).click();
  await expect(editor.getByLabel('Profile name')).toHaveValue('kwerro-e2e-keys');
  await editor.getByRole('button', { name: 'Test connection' }).click();
  // The profile's keys were found; the community server refuses the mechanism.
  await expect(page.getByTestId('editor-status')).toContainText(
    'The server does not offer this sign-in method',
  );
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor).toBeHidden();
  const saved = await page.evaluate(async () => {
    const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
    const { connections } = await api.connections.list();
    const found = connections.find((c) => c.profile.name === 'AWS UI');
    if (found?.profile.id) await api.connections.delete({ id: found.profile.id });
    return found?.profile.connection.auth;
  });
  expect(saved).toEqual({
    mechanism: 'MONGODB-AWS',
    aws: { source: 'profile', profile: 'kwerro-e2e-keys' },
  });

  // Kerberos: password sign-in is offered on Windows only.
  editor = await newConnection('Kerberos UI');
  await editor.getByLabel('Method').selectOption('GSSAPI');
  await editor.getByLabel('Principal').fill('alice@KWERRO.TEST');
  await editor.getByLabel('Service name').fill('mongodb');
  await expect(editor.getByRole('radio', { name: 'Password' })).toHaveCount(
    process.platform === 'win32' ? 1 : 0,
  );
  await editor.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByTestId('editor-status')).toContainText('Kerberos sign-in failed');
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await expect(editor).toBeHidden();
});

test('compares two collections by the keyboard: counts, the differences and both documents', async () => {
  const seed = new MongoClient(mongod.getUri());
  const db = seed.db('cmpe');
  await db.collection<{ _id: number; name: string; n?: number }>('leftside').insertMany([
    { _id: 1, name: 'same' },
    { _id: 2, name: 'before', n: 1 },
    { _id: 3, name: 'only left' },
  ]);
  await db.collection<{ _id: number; name: string; n?: Double }>('rightside').insertMany([
    { _id: 1, name: 'same' },
    { _id: 2, name: 'after', n: new Double(1) },
    { _id: 4, name: 'only right' },
  ]);
  const page = await app.firstWindow();
  const id = await saveTestConnection('Compare UI', false);
  await page.reload();
  try {
    await openByKeyboard(page, /Compare UI/, 'cmpe', 'leftside');
    await page.keyboard.press('ControlOrMeta+Shift+P');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette.getByRole('combobox')).toBeFocused();
    await page.keyboard.type('Compare collections');
    await expect(palette.getByRole('option').first()).toContainText('Compare collections');
    await page.keyboard.press('Enter');

    // The left side is the tab's collection; the right is chosen.
    const dialog = page.getByRole('dialog', { name: 'Compare' });
    const left = dialog.getByRole('group', { name: 'Left' });
    const right = dialog.getByRole('group', { name: 'Right' });
    await expect(left.getByLabel('Collection')).toHaveValue('leftside');
    await right.getByLabel('Database').selectOption('cmpe');
    await right.getByLabel('Collection').selectOption('rightside');
    expect(await auditAccessibility(page)).toEqual([]);
    await press(dialog.getByRole('button', { name: 'Compare', exact: true }));
    await expect(dialog).toBeHidden();

    const status = page.getByTestId('compare-status');
    await expect(status).toHaveText(
      'Done. 1 only on the left, 1 only on the right, 1 changed, 1 the same.',
    );
    const list = page.getByRole('listbox', { name: 'Differences' });
    await expect(list.getByRole('option')).toHaveCount(3);
    await list.focus();
    await expect(list).toBeFocused();
    // The changed document comes first (_id order); its fields and both sides show.
    const changes = page.getByRole('list', { name: 'What differs' });
    await expect(changes).toContainText('name — another value');
    await expect(changes).toContainText('n — another number type, same value');
    await expect(page.getByRole('region', { name: 'Left' })).toContainText('"before"');
    await expect(page.getByRole('region', { name: 'Right' })).toContainText('"after"');
    await page.keyboard.press('ArrowDown');
    await expect(list.getByRole('option', { selected: true })).toContainText('Only left');
    await expect(page.getByRole('region', { name: 'Right' })).toContainText(
      'Not on this side now.',
    );
    await choose(page.getByRole('group', { name: 'Show' }), 'Only right');
    await expect(list.getByRole('option')).toHaveCount(1);
    expect(await auditAccessibility(page)).toEqual([]);

    // Every difference, with both documents, to a file main asks for.
    const exportDir = mkdtempSync(join(tmpdir(), 'kwerro-e2e-compare-'));
    const exported = join(exportDir, 'differences.json');
    try {
      await answerSaveDialog(exported);
      await press(page.getByRole('button', { name: 'Export differences…' }));
      await expect(page.getByTestId('compare-export-status')).toHaveText('Exported 3 differences.');
      const records = JSON.parse(readFileSync(exported, 'utf8')) as { status: string }[];
      expect(records.map((record) => record.status)).toEqual(['changed', 'removed', 'added']);
    } finally {
      rmSync(exportDir, { recursive: true, force: true });
    }

    // Compare only read: nothing changed on either side.
    expect(await db.collection('leftside').countDocuments()).toBe(3);
    expect(await db.collection<{ _id: number }>('rightside').findOne({ _id: 2 })).toMatchObject({
      name: 'after',
    });
    await page.keyboard.press('ControlOrMeta+W');
  } finally {
    await db.dropDatabase();
    await seed.close();
    await page.evaluate(async (connectionId) => {
      const api = (window as unknown as { kwerro: KwerroApi }).kwerro;
      await api.connections.disconnect({ id: connectionId });
      await api.connections.delete({ id: connectionId });
    }, id);
  }
});

test('watches changes live on a replica set, and stops on Stop', async () => {
  const page = await app.firstWindow();
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1 },
    instanceOpts: [{ launchTimeout: 60_000 }],
  });
  const seed = new MongoClient(replSet.getUri());
  let connectionId = '';
  try {
    await seed.db('live').collection('feed').insertOne({ n: 0 });
    connectionId = await saveTestConnection('Live E2E', false, undefined, replSet.getUri());
    // The sidebar reads saved connections on load. Near the end of the file, so no later test loses its tabs.
    await page.reload();
    const tree = page.getByRole('tree', { name: 'Connections' });
    // A new replica set can take a while to elect its primary and answer the first listing.
    const connection = tree.getByRole('treeitem', { name: /Live E2E/ });
    await press(connection, 'ArrowRight');
    await expect(connection).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
    const live = tree.getByRole('treeitem', { name: /^live/ });
    await expect(live).toBeVisible({ timeout: 30_000 });
    await press(live, 'ArrowRight');
    await expect(live).toHaveAttribute('aria-expanded', 'true');
    await openRowMenu(page, tree.getByRole('treeitem', { name: 'feed', exact: true }));
    await press(page.getByRole('menuitem', { name: 'Open with query script' }));
    const panel = page.getByRole('tabpanel');
    const bar = panel.getByRole('search', { name: 'Query' });
    const script = await queryEditor(bar, 'Query script');
    const status = panel.getByTestId('watch-status');
    const count = panel.getByTestId('watch-count');

    await typeQuery(script, 'db.feed.watch([{ $match: { operationType: "insert" } }])');
    await bar.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(status).toHaveText(/Live/, { timeout: 30_000 });
    await seed.db('live').collection('feed').insertOne({ n: 1, label: 'first change' });
    await expect(count).toHaveText('1 events');
    await panel.getByRole('button', { name: 'JSON', exact: true }).click();
    await expect(panel.getByTestId('json-view')).toContainText('first change');

    // Stop closes the stream; later changes do not arrive. Restart opens it again.
    await panel.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(status).toHaveText('Stopped');
    await seed.db('live').collection('feed').insertOne({ n: 2 });
    await page.waitForTimeout(1_500);
    await expect(count).toHaveText('1 events');
    await panel.getByRole('button', { name: 'Restart' }).click();
    await expect(status).toHaveText(/Live/);
    await expect(count).toHaveText('0 events');

    // Closing the result stops it: Reset closes every result.
    await bar.getByRole('button', { name: 'Reset' }).click();
    await expect(panel.getByRole('tablist', { name: 'Results' })).toHaveCount(0);
  } finally {
    if (connectionId) {
      await page.evaluate(
        (id) => (window as unknown as { kwerro: KwerroApi }).kwerro.connections.delete({ id }),
        connectionId,
      );
    }
    await seed.close();
    await replSet.stop();
  }
});

test('runs a transaction, explains a find and shows help in a shell on a replica set', async () => {
  const page = await app.firstWindow();
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1 },
    instanceOpts: [{ launchTimeout: 60_000 }],
  });
  const seed = new MongoClient(replSet.getUri());
  const accounts = seed.db('bank').collection<{ _id: string; balance: number }>('accounts');
  let connectionId = '';
  try {
    await accounts.insertMany([
      { _id: 'a', balance: 100 },
      { _id: 'b', balance: 0 },
    ]);
    connectionId = await saveTestConnection('Bank E2E', false, undefined, replSet.getUri());
    // The sidebar reads saved connections on load. Last in the file, so no later test loses its tabs.
    await page.reload();
    const tree = page.getByRole('tree', { name: 'Connections' });
    const connection = tree.getByRole('treeitem', { name: /Bank E2E/ });
    await connection.dblclick();
    await expect(connection).toHaveAttribute('aria-expanded', 'true');
    const bank = tree.getByRole('treeitem', { name: /^bank/ });
    await bank.focus();
    await page.keyboard.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Open shell' }).click();
    const panel = page.getByRole('tabpanel');
    await expect(panel.getByTestId('shell-status')).toHaveText('Ready');
    const input = await shellInput(panel);
    const entries = panel.getByRole('log', { name: 'Shell output' }).getByTestId('shell-entry');

    // Help is the shell's own text: for the shell, and for one method.
    await enterInput(input, 'help');
    await expect(entries.last().getByTestId('shell-text')).toContainText('use <database>');
    await enterInput(input, 'db.accounts.find.help()');
    await expect(entries.last().getByTestId('shell-text')).toContainText(
      'find(filter?, projection?, options?)',
    );

    // A transaction's writes land together.
    await enterInput(
      input,
      'const s = db.getMongo().startSession(); s.withTransaction((t) => { const c = t.getDatabase("bank").accounts; c.updateOne({ _id: "a" }, { $inc: { balance: -40 } }); c.updateOne({ _id: "b" }, { $inc: { balance: 40 } }); return "moved"; })',
    );
    // The value, not the echoed input, which says "moved" too.
    await expect(entries.last().getByTestId('shell-value')).toContainText('moved');
    expect(await accounts.find().sort({ _id: 1 }).toArray()).toEqual([
      { _id: 'a', balance: 60 },
      { _id: 'b', balance: 40 },
    ]);
    // One that throws leaves nothing behind.
    await enterInput(
      input,
      's.withTransaction((t) => { t.getDatabase("bank").accounts.deleteOne({ _id: "a" }); throw new Error("changed my mind"); })',
    );
    await expect(entries.last().getByRole('alert')).toContainText('changed my mind');
    expect(await accounts.countDocuments()).toBe(2);

    // A plan shows in the plan view.
    await enterInput(input, 'db.accounts.find({ balance: { $gt: 10 } }).explain("executionStats")');
    await expect(entries.last().getByTestId('explain-view')).toBeVisible();
  } finally {
    if (connectionId) {
      await page.evaluate(
        (id) => (window as unknown as { kwerro: KwerroApi }).kwerro.connections.delete({ id }),
        connectionId,
      );
    }
    await seed.close();
    await replSet.stop();
  }
});
