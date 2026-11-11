// SPDX-License-Identifier: GPL-3.0-or-later

import {
  useId,
  type ComponentProps,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from './cn';

const control = cn(
  'rounded-md border border-control-border bg-bg px-2.5 text-sm text-text',
  'placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-focus',
  'disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-danger',
);

/**
 * Controls fill their container unless the caller gives a width: `cn` does not
 * merge classes, and `w-full` would otherwise win over e.g. `w-40`.
 */
const width = (className: string | undefined) =>
  className && /(^|\s)w-/.test(className) ? 'shrink-0' : 'w-full';

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(control, width(className), 'h-9', className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea className={cn(control, width(className), 'py-2 font-mono', className)} {...rest} />
  );
}

/** A native select with its own chevron (`.bw-select`); takes a `ref`, e.g. to move focus to it. */
export function Select({ className, ...rest }: ComponentProps<'select'>) {
  return <select className={cn(control, width(className), 'bw-select h-9', className)} {...rest} />;
}

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  /** Shown instead of the hint, and marks the control invalid. */
  error?: ReactNode;
  className?: string;
  /** Renders the control, wired to the label, hint and error. */
  children: (control: FieldControlProps) => ReactNode;
}

/** A labelled form control with an optional hint and error message. */
export function Field({ label, hint, error, className, children }: FieldProps) {
  const id = useId();
  const messageId = `${id}-message`;
  const message = error ?? hint;
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children({
        id,
        ...(message ? { 'aria-describedby': messageId } : {}),
        ...(error ? { 'aria-invalid': true } : {}),
      })}
      {message && (
        <p id={messageId} className={cn('text-xs', error ? 'text-danger' : 'text-muted')}>
          {message}
        </p>
      )}
    </div>
  );
}

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: ReactNode;
  hint?: ReactNode;
}

export function Checkbox({ label, hint, className, ...rest }: CheckboxProps) {
  const id = useId();
  return (
    <div className={cn('flex items-start gap-2', className)}>
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 size-4 accent-primary"
        {...(hint ? { 'aria-describedby': `${id}-hint` } : {})}
        {...rest}
      />
      <div className="flex flex-col">
        <label htmlFor={id} className="text-sm">
          {label}
        </label>
        {hint && (
          <p id={`${id}-hint`} className="text-xs text-muted">
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}

export interface RadioOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps<T extends string> {
  legend: ReactNode;
  value: T;
  options: RadioOption<T>[];
  onChange: (value: T) => void;
  className?: string;
}

/** Native radio buttons styled as a segmented control. */
export function RadioGroup<T extends string>({
  legend,
  value,
  options,
  onChange,
  className,
}: RadioGroupProps<T>) {
  const name = useId();
  return (
    <fieldset className={cn('flex min-w-0 flex-col gap-1', className)}>
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className="inline-flex w-fit flex-wrap rounded-md border border-control-border bg-bg p-0.5">
        {options.map((option) => (
          <label
            key={option.value}
            className={cn(
              'cursor-pointer rounded px-3 py-1 text-sm has-focus-visible:outline-2 has-focus-visible:outline-focus',
              option.value === value ? 'bg-surface font-semibold shadow-sm' : 'text-muted',
              option.disabled && 'cursor-not-allowed opacity-50',
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              value={option.value}
              checked={option.value === value}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
