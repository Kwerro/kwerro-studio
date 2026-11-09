// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { rankByFuzzyMatch, type FuzzyMatch } from '@burrowly/core';
import { Dialog, cn } from '@burrowly/ui';
import { useCommand } from '../commands/registry';
import { useConnectionList } from '../connections/queries';
import { t } from '../i18n';
import { commandItems, goToItems, type PaletteItem } from './palette-items';
import { usePalette, type PaletteMode } from './palette-store';

/** How many results are drawn; typing narrows the rest down. */
const SHOWN = 50;

/**
 * The command palette (Mod+Shift+P) and Go to (Mod+P): a filter field over a
 * list, in the WAI-ARIA combobox pattern. Focus stays in the field; the arrow
 * keys move the active option, Enter runs it, Escape closes and returns focus.
 */
export function CommandPalette() {
  const mode = usePalette((state) => state.mode);
  const show = usePalette((state) => state.show);
  useCommand('palette.open', () => show('commands'));
  useCommand('palette.goTo', () => show('goTo'));
  return (
    <Dialog
      open={mode !== null}
      onOpenChange={(open) => !open && show(null)}
      title={mode === 'goTo' ? t('palette.goToTitle') : t('palette.commandsTitle')}
      className="max-h-[70vh]"
    >
      {mode && <PaletteBody key={mode} mode={mode} onDone={() => show(null)} />}
    </Dialog>
  );
}

function PaletteBody({ mode, onDone }: { mode: PaletteMode; onDone: () => void }) {
  const queryClient = useQueryClient();
  const connections = useConnectionList().data?.connections;
  // Built once when the palette opens: what can run, and what the sidebar has listed.
  const [items] = useState<PaletteItem[]>(() =>
    mode === 'commands' ? commandItems() : goToItems(queryClient, connections ?? []),
  );
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const results = useMemo(
    () => rankByFuzzyMatch(query, items, (item) => item.title).slice(0, SHOWN),
    [query, items],
  );
  const optionId = (index: number) => `${listId}-option-${index}`;
  const current = Math.min(active, Math.max(results.length - 1, 0));

  useEffect(() => {
    document.getElementById(optionId(current))?.scrollIntoView({ block: 'nearest' });
  });

  const choose = (item: PaletteItem | undefined) => {
    if (!item?.enabled) return;
    onDone();
    // After the dialog has closed and given focus back, so the command can move it.
    requestAnimationFrame(() => item.run());
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined && results.length > 0) {
      event.preventDefault();
      setActive((current + step + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(results[current]?.item);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <input
        role="combobox"
        aria-expanded={results.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={results.length > 0 ? optionId(current) : undefined}
        aria-label={mode === 'goTo' ? t('palette.goToInput') : t('palette.commandsInput')}
        placeholder={mode === 'goTo' ? t('palette.goToInput') : t('palette.commandsInput')}
        autoFocus
        spellCheck={false}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        className={cn(
          'w-full rounded-md border border-control-border bg-bg px-2.5 py-1.5 text-sm text-text',
          'focus-visible:outline-2 focus-visible:outline-focus',
        )}
      />
      <ul
        role="listbox"
        id={listId}
        aria-label={mode === 'goTo' ? t('palette.goToTitle') : t('palette.commandsTitle')}
        className="flex max-h-96 flex-col overflow-y-auto"
      >
        {results.map(({ item, match }, index) => (
          <li
            key={item.id}
            id={optionId(index)}
            role="option"
            aria-selected={index === current}
            aria-disabled={!item.enabled || undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(item)}
            className={cn(
              'flex cursor-default items-center gap-3 rounded px-2 py-1.5 text-sm',
              index === current && 'bg-hover',
              !item.enabled && 'text-muted',
            )}
          >
            <span className="min-w-0 flex-1 truncate">
              <Highlighted text={item.title} match={match} />
              {!item.enabled && <span className="sr-only">, {t('palette.unavailable')}</span>}
            </span>
            {item.category && (
              <span className="shrink-0 truncate text-xs text-muted">{item.category}</span>
            )}
            {item.keys && <kbd className="shrink-0 font-sans text-xs text-muted">{item.keys}</kbd>}
          </li>
        ))}
      </ul>
      {results.length === 0 && <p className="px-2 text-sm text-muted">{t('palette.none')}</p>}
      <p role="status" className="sr-only">
        {results.length === 1
          ? t('palette.oneResult')
          : t('palette.results', { count: String(results.length) })}
      </p>
    </div>
  );
}

/** The title with the characters the query matched in bold. */
function Highlighted({ text, match }: { text: string; match: FuzzyMatch }) {
  const marked = new Set(match.positions);
  if (marked.size === 0) return <>{text}</>;
  return (
    <>
      {text.split('').map((character, index) =>
        marked.has(index) ? (
          <b key={index} className="font-semibold text-primary">
            {character}
          </b>
        ) : (
          character
        ),
      )}
    </>
  );
}
