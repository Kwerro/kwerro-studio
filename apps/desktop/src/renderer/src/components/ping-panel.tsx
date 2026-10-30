// SPDX-License-Identifier: GPL-3.0-or-later

import { useId, useState, type FormEvent } from 'react';
import { Button } from '@burrowly/ui';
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
    <section className="panel" aria-labelledby="ping-heading">
      <h2 id="ping-heading">{t('ping.heading')}</h2>
      <p className="panel__description">{t('ping.description')}</p>
      <form className="ping-form" onSubmit={(event) => void handleSubmit(event)}>
        <label htmlFor={inputId}>{t('ping.label')}</label>
        <input
          id={inputId}
          data-testid="ping-input"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
        />
        <Button type="submit" data-testid="ping-submit" disabled={pending}>
          {pending ? t('ping.sending') : t('ping.submit')}
        </Button>
      </form>
      <div aria-live="polite">
        {reply !== null && <p data-testid="ping-reply">{t('ping.reply', { message: reply })}</p>}
        {error !== null && (
          <p role="alert" className="panel__error" data-testid="ping-error">
            {t('error.generic', { message: error })}
          </p>
        )}
      </div>
    </section>
  );
}
