#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Renders apps/desktop/build/icon.svg to icon.png (1024 x 1024, transparent
 * outside the rounded square). electron-builder makes every platform's icon
 * from the PNG. Run with Node: the script starts the desktop app's Electron on
 * itself, which draws the SVG off screen.
 *
 *   node scripts/render-icon.mjs
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SIZE = 1024;
const self = fileURLToPath(import.meta.url);
const svgPath = fileURLToPath(new URL('../apps/desktop/build/icon.svg', import.meta.url));
const pngPath = fileURLToPath(new URL('../apps/desktop/build/icon.png', import.meta.url));

if (!process.versions['electron']) {
  // Electron is a dependency of the desktop app, not of the root.
  const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url));
  const electron = require('electron');
  const result = spawnSync(electron, [self], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
} else {
  // No top-level await here: Electron's ESM entry must not block before app is ready.
  import('electron').then(({ app, BrowserWindow }) => {
    app.disableHardwareAcceleration();
    app
      .whenReady()
      .then(async () => {
        const win = new BrowserWindow({
          width: SIZE,
          height: SIZE,
          show: false,
          frame: false,
          transparent: true,
          webPreferences: { offscreen: true },
        });
        const svg = readFileSync(svgPath, 'utf8');
        const html = `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`;
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        let image = await win.webContents.capturePage();
        if (image.getSize().width !== SIZE) {
          image = image.resize({ width: SIZE, height: SIZE, quality: 'best' });
        }
        writeFileSync(pngPath, image.toPNG());
        console.log(`Wrote ${pngPath}`);
        app.exit(0);
      })
      .catch((error) => {
        console.error(error);
        app.exit(1);
      });
  });
}
