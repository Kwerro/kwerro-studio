// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type FormEvent } from 'react';
import { valueFromInput, type BsonValue } from '@burrowly/core';
import { Button, Dialog, Field, Input } from '@burrowly/ui';
import { t, type MessageKey } from '../i18n';
import { ValueFields } from './value-editor';
import { initialInput, inputErrorKey } from './value-input-state';

/**
 * Adds a field to a document (with a name) or an item to an array (without).
 * The new value is staged with the document's other changes.
 */
export function AddValueDialog({
  kind,
  isTaken,
  onAdd,
  onClose,
}: {
  kind: 'field' | 'item';
  isTaken: (name: string) => boolean;
  onAdd: (name: string, value: BsonValue) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<MessageKey | null>(null);
  const [state, setState] = useState(() => initialInput(undefined));
  const [valueError, setValueError] = useState<MessageKey | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    let ok = true;
    if (kind === 'field') {
      const problem = isTaken(name) ? 'edit.input.nameTaken' : null;
      setNameError(problem);
      ok = problem === null;
    }
    const result = valueFromInput(state.text, state.type);
    if (!result.ok) {
      setValueError(inputErrorKey(result.error));
      return;
    }
    if (ok) onAdd(name, result.value);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t(kind === 'field' ? 'edit.add.fieldTitle' : 'edit.add.itemTitle')}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        {kind === 'field' && (
          <Field label={t('edit.input.name')} error={nameError && t(nameError)}>
            {(control) => (
              <Input
                {...control}
                value={name}
                autoFocus
                spellCheck={false}
                className="font-mono"
                onChange={(event) => {
                  setName(event.target.value);
                  setNameError(null);
                }}
              />
            )}
          </Field>
        )}
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{t('edit.input.value')}</span>
          <ValueFields
            state={state}
            onChange={(next) => {
              setState(next);
              setValueError(null);
            }}
            error={valueError}
            label={t('edit.input.value')}
            autoFocus={kind === 'item'}
          />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('edit.document.cancel')}
          </Button>
          <Button type="submit">{t('edit.add.submit')}</Button>
        </div>
      </form>
    </Dialog>
  );
}
