// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { Button, Dialog, Field, Input, cn } from '@burrowly/ui';
import { t } from '../i18n';
import { groupColorClasses } from './tab-group-colors';
import { groupColors, type GroupColor } from './tab-groups';

/** A new group's name and colour, or an existing group's to change. */
export function TabGroupDialog({
  initial,
  onSave,
  onClose,
}: {
  /** The group as it is; absent for a new one. */
  initial?: { name: string; color: GroupColor };
  onSave: (name: string, color: GroupColor) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [color, setColor] = useState<GroupColor>(initial?.color ?? 'blue');
  const save = () => {
    onSave(name, color);
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(initial ? 'tabs.group.editTitle' : 'tabs.group.newTitle')}
      footer={
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t('tabs.group.cancel')}
          </Button>
          <Button size="sm" onClick={save}>
            {t(initial ? 'tabs.group.save' : 'tabs.group.create')}
          </Button>
        </div>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Field label={t('tabs.group.name')} hint={t('tabs.group.nameHint')}>
          {(control) => (
            <Input
              {...control}
              autoFocus
              autoComplete="off"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t('tabs.group.color')}</legend>
          <div className="flex flex-wrap gap-2">
            {groupColors.map((choice) => (
              <label
                key={choice}
                title={t(`tabs.group.colors.${choice}`)}
                className={cn(
                  'flex size-8 cursor-pointer items-center justify-center rounded-full',
                  'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus',
                  groupColorClasses[choice].chip,
                  color === choice && 'ring-2 ring-text ring-offset-2 ring-offset-surface',
                )}
              >
                <input
                  type="radio"
                  name="tab-group-color"
                  value={choice}
                  checked={color === choice}
                  onChange={() => setColor(choice)}
                  aria-label={t(`tabs.group.colors.${choice}`)}
                  className="sr-only"
                />
                {color === choice && <span aria-hidden>✓</span>}
              </label>
            ))}
          </div>
        </fieldset>
      </form>
    </Dialog>
  );
}
