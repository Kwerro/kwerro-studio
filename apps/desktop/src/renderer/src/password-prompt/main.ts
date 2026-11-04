// SPDX-License-Identifier: GPL-3.0-or-later

import { t } from '../i18n';
import './prompt.css';

/*
 * The password prompt's page: no framework, and nothing else in its window.
 * What is typed goes to main and stays out of the page's own state. Cancel,
 * Escape and closing the window all close it, which main takes as Cancel.
 */

declare global {
  interface Window {
    burrowlyPrompt: { submit: (password: string) => Promise<unknown> };
  }
}

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const input = element<HTMLInputElement>('password');
const submit = element<HTMLButtonElement>('submit');
const cancel = element<HTMLButtonElement>('cancel');

element('label').textContent = t('passwordPrompt.label');
element('note').textContent = t('passwordPrompt.note');
submit.textContent = t('passwordPrompt.submit');
cancel.textContent = t('passwordPrompt.cancel');

input.addEventListener('input', () => {
  submit.disabled = input.value === '';
});
element('prompt').addEventListener('submit', (event) => {
  event.preventDefault();
  const password = input.value;
  if (password === '') return;
  input.value = '';
  void window.burrowlyPrompt.submit(password);
});
cancel.addEventListener('click', () => window.close());
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.close();
});
input.focus();
