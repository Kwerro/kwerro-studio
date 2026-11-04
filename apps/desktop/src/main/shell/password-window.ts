// SPDX-License-Identifier: GPL-3.0-or-later

import { BrowserWindow } from 'electron';

export interface PasswordWindowOptions {
  title: string;
  parent: BrowserWindow | undefined;
  preload: string;
  /** Loads the prompt's page. */
  load: (window: BrowserWindow) => void;
}

/**
 * The password prompt's window, as locked down as the main one. It stays above
 * the main window but is not modal, so Stop can still be pressed there.
 */
export function openPasswordWindow({
  title,
  parent,
  preload,
  load,
}: PasswordWindowOptions): BrowserWindow {
  const window = new BrowserWindow({
    width: 400,
    height: 200,
    useContentSize: true,
    show: false,
    title,
    ...(parent && { parent }),
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  // The title names the connection; the page's own would replace it.
  window.on('page-title-updated', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  load(window);
  return window;
}
