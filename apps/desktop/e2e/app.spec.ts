// SPDX-License-Identifier: GPL-3.0-or-later

import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

let app: ElectronApplication;

test.beforeAll(async () => {
  // Some hosts (e.g. editor extension terminals) export ELECTRON_RUN_AS_NODE, which
  // would start Electron as plain Node. Strip it so the real app boots.
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: env as Record<string, string>,
  });
});

test.afterAll(async () => {
  await app?.close();
});

test('boots and shows build info over IPC', async () => {
  const page = await app.firstWindow();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Burrowly');
  await expect(page.getByTestId('app-info')).toBeVisible();
});

test('completes a validated IPC round trip', async () => {
  const page = await app.firstWindow();
  await page.getByTestId('ping-input').fill('e2e check');
  await page.getByTestId('ping-submit').click();
  await expect(page.getByTestId('ping-reply')).toHaveText('Reply: pong: e2e check');
});

test('surfaces a validation error for an invalid request', async () => {
  const page = await app.firstWindow();
  await page.getByTestId('ping-input').fill('');
  await page.getByTestId('ping-submit').click();
  await expect(page.getByTestId('ping-error')).toContainText('The request was not valid.');
});

test('renderer is isolated from Node.js and ipcRenderer', async () => {
  const page = await app.firstWindow();
  const exposure = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      require: typeof w['require'],
      process: typeof w['process'],
      ipcRenderer: typeof w['ipcRenderer'],
      apiKeys: Object.keys(w['burrowly'] as object).sort(),
    };
  });
  expect(exposure).toEqual({
    require: 'undefined',
    process: 'undefined',
    ipcRenderer: 'undefined',
    apiKeys: ['app', 'system'],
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
