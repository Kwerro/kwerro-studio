#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Renders apps/desktop/build/icon.svg to icon.png (1024 x 1024, transparent
 * outside the rounded square), from which electron-builder makes every
 * platform's icon, and to the Microsoft Store tiles in build/appx/. Run with
 * Node: the script starts the desktop app's Electron on itself, which draws
 * the SVG off screen.
 *
 *   node scripts/render-icon.mjs
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const build = (name) => fileURLToPath(new URL(`../apps/desktop/build/${name}`, import.meta.url));

/**
 * What to draw: the canvas, and how wide the icon is on it. `full` draws the
 * rounded square edge to edge (the SVG keeps macOS's margin around it), which
 * small Windows tiles need to read at 44 px.
 */
const OUTPUTS = [
  { file: 'icon.png', width: 1024, height: 1024, icon: 1024, full: false },
  // The Store and Windows tiles (electron-builder's appx assets), on a transparent ground:
  // Windows shows the package's background colour behind them.
  { file: 'appx/StoreLogo.png', width: 50, height: 50, icon: 50, full: true },
  { file: 'appx/Square44x44Logo.png', width: 44, height: 44, icon: 44, full: true },
  { file: 'appx/SmallTile.png', width: 71, height: 71, icon: 56, full: true },
  { file: 'appx/Square150x150Logo.png', width: 150, height: 150, icon: 96, full: true },
  { file: 'appx/LargeTile.png', width: 310, height: 310, icon: 200, full: true },
  { file: 'appx/Wide310x150Logo.png', width: 310, height: 150, icon: 96, full: true },
];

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
        const svg = readFileSync(build('icon.svg'), 'utf8');
        // The square sits at 100..924 of the 1024 canvas.
        const full = svg.replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"');
        // Everything on one page, each output in its own box, then cut out of one capture:
        // Electron refuses a second off-screen page load in the same run.
        const COLUMN = 1040;
        let y = 0;
        const placed = OUTPUTS.map((out) => {
          const at = out.file === 'icon.png' ? { x: 0, y: 0 } : { x: COLUMN, y };
          if (out.file !== 'icon.png') y += out.height + 16;
          return { ...out, ...at };
        });
        const boxes = placed
          .map(
            (out) =>
              `<div style="position:absolute;left:${out.x}px;top:${out.y}px;width:${out.width}px;height:${out.height}px;display:grid;place-items:center">` +
              (out.full ? full : svg).replace(
                '<svg ',
                `<svg style="width:${out.icon}px;height:${out.icon}px;display:block" `,
              ) +
              '</div>',
          )
          .join('');
        const width = COLUMN + Math.max(...OUTPUTS.map((out) => out.width));
        const height = Math.max(1024, y);
        const win = new BrowserWindow({
          width,
          height,
          show: false,
          frame: false,
          transparent: true,
          webPreferences: { offscreen: true },
        });
        const html = `<!doctype html><style>html,body{margin:0;background:transparent;overflow:hidden}</style>${boxes}`;
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        let page = await win.webContents.capturePage();
        if (page.getSize().width !== width) page = page.resize({ width, height, quality: 'best' });
        mkdirSync(build('appx'), { recursive: true });
        for (const out of placed) {
          const image = page.crop({ x: out.x, y: out.y, width: out.width, height: out.height });
          writeFileSync(build(out.file), image.toPNG());
          console.log(`Wrote ${out.file} (${out.width} x ${out.height})`);
        }
        app.exit(0);
      })
      .catch((error) => {
        console.error(error);
        app.exit(1);
      });
  });
}
