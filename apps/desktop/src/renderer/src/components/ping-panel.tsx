// SPDX-License-Identifier: GPL-3.0-or-later

import { useId, useState, type FormEvent } from 'react';
import { Button, Input } from '@burrowly/ui';
import { t } from '../i18n';
import { errorMessage } from '../error-message';

export function PingPanel() {
  const inputId = useId();
  const [message, setMessage] = useState('hello from the renderer');
  const [reply, setReply] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    setReply(null);
    try {
      const response = await window.burrowly.system.ping({ message });
      setReply(response.message);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      className="rounded-lg border border-border bg-surface p-4"
      aria-labelledby="ping-heading"
    >
      <h3 id="ping-heading" className="mb-1 font-semibold">
        {t('ping.heading')}
      </h3>
      <p className="mb-3 text-sm text-muted">{t('ping.description')}</p>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => void handleSubmit(event)}
      >
        <label htmlFor={inputId} className="basis-full text-sm font-medium">
          {t('ping.label')}
        </label>
        <Input
          id={inputId}
          className="min-w-0 flex-1"
          data-testid="ping-input"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
        />
        <Button type="submit" data-testid="ping-submit" disabled={pending}>
          {pending ? t('ping.sending') : t('ping.submit')}
        </Button>
      </form>
      <div aria-live="polite">
        {reply !== null && (
          <p className="mt-2 text-sm" data-testid="ping-reply">
            {t('ping.reply', { message: reply })}
          </p>
        )}
        {error !== null && (
          <p role="alert" className="text-sm text-danger" data-testid="ping-error">
            {t('error.generic', { message: error })}
          </p>
        )}
      </div>
    </section>
  );
}
