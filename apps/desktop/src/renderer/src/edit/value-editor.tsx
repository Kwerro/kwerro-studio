// SPDX-License-Identifier: GPL-3.0-or-later

import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react';
import {
  inputForType,
  takesNoText,
  valueFromInput,
  type BsonType,
  type BsonValue,
} from '@kwerro/core';
import { Input, Select, cn } from '@kwerro/ui';
import { t, type MessageKey } from '../i18n';
import {
  initialInput,
  inputErrorKey,
  typeChoices,
  type ValueInputState,
} from './value-input-state';

/**
 * Calls `onOutside` when the pointer goes down anywhere outside `ref`: a
 * click elsewhere ends an in-place edit, as Enter or Escape would.
 */
function usePointerDownOutside(ref: RefObject<HTMLElement | null>, onOutside: () => void): void {
  const handle = useEffectEvent(onOutside);
  useEffect(() => {
    const listener = (event: PointerEvent) => {
      const element = ref.current;
      if (element && event.target instanceof Node && !element.contains(event.target)) handle();
    };
    // Capture: a row or cell below must not see the click first and start something else.
    document.addEventListener('pointerdown', listener, true);
    return () => document.removeEventListener('pointerdown', listener, true);
  }, [ref]);
}

/** A text box and a type picker, for one value. */
export function ValueFields({
  state,
  onChange,
  onKeyDown,
  error,
  label,
  compact = false,
  autoFocus = false,
  containerRef,
}: {
  /** The element around the box, the picker and the error. */
  containerRef?: Ref<HTMLSpanElement>;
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
    <span ref={containerRef} className="relative flex min-w-0 flex-1 items-center gap-1">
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
 * Edits a value in place: Enter or a click elsewhere keeps it, Escape leaves
 * it as it was. A click elsewhere with nothing changed just closes it, and
 * with a value that does not read keeps it open showing why. The text is
 * read for the chosen type and never evaluated.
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
  const [initial] = useState(() => initialInput(value));
  const [state, setState] = useState(initial);
  const [error, setError] = useState<MessageKey | null>(null);
  const commit = () => {
    const result = valueFromInput(state.text, state.type);
    if (result.ok) onCommit(result.value);
    else setError(inputErrorKey(result.error));
  };
  const container = useRef<HTMLSpanElement>(null);
  usePointerDownOutside(container, () => {
    if (state.text === initial.text && state.type === initial.type) onCancel();
    else commit();
  });
  const onKeyDown = (event: KeyboardEvent) => {
    // The tree and table must not act on keys typed here.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    }
  };
  return (
    <ValueFields
      containerRef={container}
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

/** Renames a field in place: Enter or a click elsewhere keeps the name, Escape leaves it. */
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
  const commit = () => {
    if (text !== name && isTaken(text)) setError('edit.input.nameTaken');
    else onCommit(text);
  };
  const container = useRef<HTMLSpanElement>(null);
  usePointerDownOutside(container, () => {
    if (text === name) onCancel();
    else commit();
  });
  return (
    <span ref={container} className="relative flex min-w-0 flex-1">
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
            commit();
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
