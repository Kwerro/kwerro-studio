// SPDX-License-Identifier: GPL-3.0-or-later

/** English messages. Every user-facing string lives here, never inline in components. */
export const en = {
  'app.title': 'Burrowly',
  'app.tagline': 'A free, open-source GUI for MongoDB.',
  'about.heading': 'About this build',
  'about.loading': 'Loading build information…',
  'about.version': 'Version',
  'about.platform': 'Platform',
  'about.electron': 'Electron',
  'about.chrome': 'Chromium',
  'about.node': 'Node.js',
  'ping.heading': 'IPC round trip',
  'ping.description':
    'Sends a message to the main process, which validates it and replies. Use this to check the bridge works.',
  'ping.label': 'Message',
  'ping.submit': 'Send ping',
  'ping.sending': 'Sending…',
  'ping.reply': 'Reply: {message}',
  'error.generic': 'Something went wrong: {message}',
} as const;

export type MessageKey = keyof typeof en;
