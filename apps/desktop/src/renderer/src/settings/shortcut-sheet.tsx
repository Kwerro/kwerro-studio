// SPDX-License-Identifier: GPL-3.0-or-later

import { useId, useState } from 'react';
import { fuzzyMatch } from '@burrowly/core';
import {
  COMMAND_CATEGORY_TITLES,
  COMMAND_IDS,
  COMMAND_TITLES,
  COMMANDS,
  chordLabel,
  commandKeys,
  type CommandCategory,
} from '@burrowly/shared';
import { Dialog, Input } from '@burrowly/ui';
import { platform, useCommand } from '../commands/registry';
import { t, type MessageKey } from '../i18n';

interface SheetRow {
  title: string;
  keys: string[];
}

/** Keys that belong to a kind of control rather than a command: trees, lists, menus. */
const CONTROL_KEYS: Array<[title: MessageKey, keys: MessageKey]> = [
  ['shortcuts.move', 'shortcuts.move.keys'],
  ['shortcuts.expand', 'shortcuts.expand.keys'],
  ['shortcuts.menu', 'shortcuts.menu.keys'],
  ['shortcuts.edit', 'shortcuts.edit.keys'],
  ['shortcuts.shellRun', 'shortcuts.shellRun.keys'],
  ['shortcuts.shellHistory', 'shortcuts.shellHistory.keys'],
  ['shortcuts.stage', 'shortcuts.stage.keys'],
];

const ORDER: CommandCategory[] = ['app', 'tabs', 'view', 'query', 'connection', 'help'];

/** Every key Burrowly answers to on this platform, grouped, from the command list. */
function sheetGroups(): Array<{ title: string; rows: SheetRow[] }> {
  const groups = ORDER.map((category) => ({
    title: COMMAND_CATEGORY_TITLES[category],
    rows: COMMAND_IDS.filter((id) => COMMANDS[id].category === category)
      .map((id) => ({
        title: COMMAND_TITLES[id],
        keys: commandKeys(id, platform).map((chord) => chordLabel(chord, platform)),
      }))
      .filter((row) => row.keys.length > 0),
  }));
  return [
    ...groups,
    {
      title: t('shortcuts.controls'),
      rows: CONTROL_KEYS.map(([title, keys]) => ({ title: t(title), keys: [t(keys)] })),
    },
  ].filter((group) => group.rows.length > 0);
}

/** The keyboard shortcut sheet (F1): every key, searchable by what it does. */
export function ShortcutSheet() {
  const [open, setOpen] = useState(false);
  useCommand('help.shortcuts', () => setOpen(true));
  return (
    <Dialog open={open} onOpenChange={setOpen} title={t('shortcuts.title')} size="lg">
      {open && <SheetBody />}
    </Dialog>
  );
}

function SheetBody() {
  const [query, setQuery] = useState('');
  const [all] = useState(sheetGroups);
  const groups = all
    .map((group) => ({
      ...group,
      rows: group.rows.filter((row) => fuzzyMatch(query, row.title) !== null),
    }))
    .filter((group) => group.rows.length > 0);
  const count = groups.reduce((sum, group) => sum + group.rows.length, 0);
  const searchId = useId();
  return (
    <div className="flex flex-col gap-4">
      <label htmlFor={searchId} className="sr-only">
        {t('shortcuts.search')}
      </label>
      <Input
        id={searchId}
        type="search"
        placeholder={t('shortcuts.search')}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className="py-1.5"
      />
      <p role="status" className="sr-only">
        {count === 1 ? t('palette.oneResult') : t('palette.results', { count: String(count) })}
      </p>
      {groups.map((group) => (
        <table key={group.title} className="w-full text-left text-sm">
          <caption className="pb-1 text-left text-xs font-semibold tracking-wide text-muted uppercase">
            {group.title}
          </caption>
          <tbody>
            {group.rows.map((row) => (
              <tr key={row.title} className="border-t border-border">
                <th scope="row" className="py-1.5 pr-4 font-normal">
                  {row.title}
                </th>
                <td className="py-1.5 text-right">
                  {row.keys.map((key, index) => (
                    <span key={key}>
                      {index > 0 && <span className="text-muted"> {t('shortcuts.or')} </span>}
                      <kbd className="rounded border border-control-border px-1.5 py-0.5 font-sans text-xs">
                        {key}
                      </kbd>
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
      {count === 0 && <p className="text-sm text-muted">{t('palette.none')}</p>}
    </div>
  );
}
