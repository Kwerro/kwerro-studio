// SPDX-License-Identifier: GPL-3.0-or-later

import {
  editableTypes,
  inputText,
  type BsonType,
  type BsonValue,
  type ValueInputError,
} from '@burrowly/core';
import type { MessageKey } from '../i18n';

/** The types to offer: the editable ones, plus the value's own if it is a rarer one. */
export function typeChoices(current: BsonType): BsonType[] {
  return (editableTypes as readonly BsonType[]).includes(current)
    ? [...editableTypes]
    : [...editableTypes, current];
}

export const inputErrorKey = (error: ValueInputError): MessageKey => `edit.input.${error}`;

export interface ValueInputState {
  type: BsonType;
  text: string;
}

export function initialInput(value: BsonValue | undefined): ValueInputState {
  return value ? { type: value.type, text: inputText(value) } : { type: 'string', text: '' };
}
