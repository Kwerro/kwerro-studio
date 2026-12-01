// SPDX-License-Identifier: GPL-3.0-or-later

import type { CommandId } from './commands';

/**
 * Command titles in English: the menu (main) and the palette and shortcut
 * sheet (renderer) read the same text. Another language adds a table like it.
 */
export const COMMAND_TITLES: Record<CommandId, string> = {
  'palette.open': 'Command palette…',
  'palette.goTo': 'Go to…',
  'settings.open': 'Settings…',
  'help.shortcuts': 'Keyboard shortcuts',
  'help.reportIssue': 'Report a problem…',
  'help.about': 'About Kwerro Studio',
  'connection.new': 'New connection…',
  'connection.import': 'Import connections…',
  'connection.export': 'Export connections…',
  'session.new': 'New session',
  'session.open': 'Open session…',
  'session.rename': 'Rename session…',
  'session.delete': 'Delete session…',
  'tab.close': 'Close tab',
  'tab.duplicate': 'Duplicate tab',
  'tab.next': 'Next tab',
  'tab.previous': 'Previous tab',
  'tab.go1': 'Tab 1',
  'tab.go2': 'Tab 2',
  'tab.go3': 'Tab 3',
  'tab.go4': 'Tab 4',
  'tab.go5': 'Tab 5',
  'tab.go6': 'Tab 6',
  'tab.go7': 'Tab 7',
  'tab.go8': 'Tab 8',
  'tab.go9': 'Last tab',
  'area.next': 'Next area',
  'area.previous': 'Previous area',
  'view.refresh': 'Refresh',
  'query.run': 'Run the query at the cursor',
  'query.runAll': 'Run all queries',
  'query.explain': 'Explain the query',
  'query.save': 'Save the query',
  'shell.open': 'Open a shell',
  'server.open': 'Open server status',
  'compare.open': 'Compare collections…',
};

/** The categories' names, as the palette and the shortcut sheet group commands. */
export const COMMAND_CATEGORY_TITLES = {
  app: 'Kwerro',
  session: 'Sessions',
  tabs: 'Tabs',
  view: 'View',
  query: 'Query editor',
  connection: 'Connection',
  help: 'Help',
} as const;
