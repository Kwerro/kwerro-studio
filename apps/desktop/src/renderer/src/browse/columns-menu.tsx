// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { Button, Checkbox, Input, Popover } from '@burrowly/ui';
import { t } from '../i18n';

/** Long lists of fields get a box to find one by name. */
const FIND_FROM = 8;

/**
 * Chooses which top-level fields the table shows as columns: a checkbox per
 * field of the page, Show all and Hide all, and a box to find a field by name
 * when there are many. Hidden fields stay hidden on other pages of the tab.
 */
export function ColumnsMenu({
  columns,
  hidden,
  onChange,
}: {
  /** The page's top-level fields, in the table's order. */
  columns: readonly string[];
  /** Fields the user hid; some may not be on this page. */
  hidden: readonly string[];
  onChange: (hidden: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState('');
  const hiddenHere = columns.filter((field) => hidden.includes(field)).length;
  const needle = find.trim().toLowerCase();
  const listed = needle ? columns.filter((field) => field.toLowerCase().includes(needle)) : columns;

  const setShown = (field: string, show: boolean): void => {
    onChange(show ? hidden.filter((name) => name !== field) : [...hidden, field]);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setFind('');
      }}
      label={t('table.columns.label')}
      className="w-72"
      trigger={
        <Button size="sm" variant="secondary">
          {hiddenHere > 0
            ? t('table.columns.someHidden', {
                shown: String(columns.length - hiddenHere),
                total: String(columns.length),
              })
            : t('table.columns.open')}{' '}
          ▾
        </Button>
      }
    >
      <div className="flex min-h-0 flex-col gap-2 p-3">
        <h3 className="font-semibold">{t('table.columns.label')}</h3>
        {columns.length >= FIND_FROM && (
          <Input
            type="search"
            aria-label={t('table.columns.find')}
            placeholder={t('table.columns.find')}
            value={find}
            onChange={(event) => setFind(event.target.value)}
          />
        )}
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={hiddenHere === 0}
            onClick={() => onChange(hidden.filter((field) => !columns.includes(field)))}
          >
            {t('table.columns.showAll')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={hiddenHere === columns.length}
            onClick={() => onChange([...new Set([...hidden, ...columns])])}
          >
            {t('table.columns.hideAll')}
          </Button>
        </div>
        {listed.length === 0 ? (
          <p className="text-muted">{t('table.columns.noMatch')}</p>
        ) : (
          <ul className="flex min-h-0 flex-col gap-1.5 overflow-y-auto font-mono text-xs">
            {listed.map((field) => (
              <li key={field}>
                <Checkbox
                  label={field}
                  checked={!hidden.includes(field)}
                  onChange={(event) => setShown(field, event.target.checked)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Popover>
  );
}
