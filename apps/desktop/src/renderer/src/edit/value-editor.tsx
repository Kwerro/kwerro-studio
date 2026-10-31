// SPDX-License-Identifier: GPL-3.0-or-later

import { useId, useState, type KeyboardEvent } from 'react';
import {
  inputForType,
  takesNoText,
  valueFromInput,
  type BsonType,
  type BsonValue,
} from '@burrowly/core';
import { Input, Select, cn } from '@burrowly/ui';
import { t, type MessageKey } from '../i18n';
import {
  initialInput,
  inputErrorKey,
  typeChoices,
  type ValueInputState,
} from './value-input-state';

/** A text box and a type picker, for one value. */
export function ValueFields({
  state,
  onChange,
  onKeyDown,
  error,
  label,
  compact = false,
  autoFocus = false,
}: {
  state: ValueInputState;
  onChange: (state: ValueInputState) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  error: MessageKey | null;
  label: string;
  compact?: boolean;
  autoFocus?: boolean;
}) {
  const errorId = useId();
  const size = compact ? 'h-6! px-1.5! py-0! text-xs' : '';
  return (
    <span className="relative flex min-w-0 flex-1 items-center gap-1">
      <Input
        aria-label={label}
        value={state.text}
        disabled={takesNoText(state.type)}
        autoFocus={autoFocus}
        spellCheck={false}
        onChange={(event) => onChange({ ...state, text: event.target.value })}
        onKeyDown={onKeyDown}
        aria-invalid={error !== null}
        {...(error && { 'aria-describedby': errorId })}
        className={cn('min-w-0 flex-1 font-mono', size, error && 'border-danger')}
      />
      <Select
        aria-label={t('edit.input.type')}
        value={state.type}
        onChange={(event) => {
          const type = event.target.value as BsonType;
          onChange({ type, text: inputForType(state.text, type) });
        }}
        onKeyDown={onKeyDown}
        className={cn('w-auto shrink-0 font-sans', size)}
      >
        {typeChoices(state.type).map((type) => (
          <option key={type} value={type}>
            {t(`type.${type}` as MessageKey)}
          </option>
        ))}
      </Select>
      {error && (
        <span
          id={errorId}
          role="alert"
          className={cn(
            'text-danger',
            compact
              ? 'absolute top-full left-0 z-20 rounded border border-border bg-surface px-1.5 py-0.5 font-sans text-[11px] shadow'
              : 'text-xs',
          )}
        >
          {t(error)}
        </span>
      )}
    </span>
  );
}

/**
 * Edits a value in place: Enter keeps it, Escape leaves it as it was. The
 * text is read for the chosen type and never evaluated.
 */
export function InlineValueEditor({
  value,
  onCommit,
  onCancel,
}: {
  value: BsonValue;
  onCommit: (value: BsonValue) => void;
  onCancel: () => void;
}) {
  const [state, setState] = useState(() => initialInput(value));
  const [error, setError] = useState<MessageKey | null>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    // The tree and table must not act on keys typed here.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const result = valueFromInput(state.text, state.type);
      if (result.ok) onCommit(result.value);
      else setError(inputErrorKey(result.error));
    }
  };
  return (
    <ValueFields
      state={state}
      onChange={(next) => {
        setState(next);
        setError(null);
      }}
      onKeyDown={onKeyDown}
      error={error}
      label={t('edit.input.value')}
      compact
      autoFocus
    />
  );
}

/** Renames a field in place: Enter keeps the name, Escape leaves it. */
export function InlineNameEditor({
  name,
  isTaken,
  onCommit,
  onCancel,
}: {
  name: string;
  isTaken: (name: string) => boolean;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(name);
  const [error, setError] = useState<MessageKey | null>(null);
  return (
    <span className="relative flex min-w-0 flex-1">
      <Input
        aria-label={t('edit.input.name')}
        value={text}
        autoFocus
        spellCheck={false}
        aria-invalid={error !== null}
        onChange={(event) => {
          setText(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            if (text !== name && isTaken(text)) setError('edit.input.nameTaken');
            else onCommit(text);
          }
        }}
        className={cn(
          'h-6! min-w-0 flex-1 px-1.5! py-0! font-mono text-xs',
          error && 'border-danger',
        )}
      />
      {error && (
        <span
          role="alert"
          className="absolute top-full left-0 z-20 rounded border border-border bg-surface px-1.5 py-0.5 font-sans text-[11px] text-danger shadow"
        >
          {t(error)}
        </span>
      )}
    </span>
  );
}
