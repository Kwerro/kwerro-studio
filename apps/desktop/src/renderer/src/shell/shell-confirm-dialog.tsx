// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import type { ShellConfirmRequest } from '@burrowly/shared';
import { Button, Dialog, Field, Input } from '@burrowly/ui';
import { WriteSummary } from '../aggregate/write-dialog';
import { t } from '../i18n';
import { PreviewSummary } from '../query/script-write-dialog';

/** The name a write asks to have typed, if it does. */
function nameToType(
  write: ShellConfirmRequest['write'],
): { name: string; label: string } | undefined {
  switch (write.kind) {
    case 'user':
      return write.by === 'name'
        ? { name: write.name, label: t('shell.confirm.userName', { name: write.name }) }
        : undefined;
    case 'pipeline':
      return write.preview.replaces
        ? {
            name: write.preview.target.collection,
            label: t('aggregate.write.confirmLabel', {
              collection: write.preview.target.collection,
            }),
          }
        : undefined;
    case 'script':
      return write.preview.confirm.by === 'name'
        ? {
            name: write.preview.confirm.name,
            label: t('script.write.confirmName', {
              of: t(`script.write.of.${write.preview.confirm.of}`),
              name: write.preview.confirm.name,
            }),
          }
        : undefined;
  }
}

const operationOf = (write: ShellConfirmRequest['write']): string => {
  switch (write.kind) {
    case 'user':
      return write.operation;
    case 'pipeline':
      return write.preview.operator;
    case 'script':
      return write.preview.operation;
  }
};

/**
 * A destructive write from the shell, waiting for the user (policy A). It
 * shows what Script mode's preview shows, and asks for the name typed when
 * the write drops something or reaches every document. Cancel stops the
 * input there; what ran before it stays done.
 */
export function ShellConfirmDialog({
  write,
  onAnswer,
}: {
  write: ShellConfirmRequest['write'];
  onAnswer: (confirmed: boolean, confirmation?: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const name = nameToType(write);
  const confirmed = !name || typed === name.name;
  const run = () => {
    if (confirmed) onAnswer(true, name ? typed : undefined);
  };
  const operation = operationOf(write);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onAnswer(false)}
      size="lg"
      title={t('shell.confirm.title')}
      footer={
        <div className="ml-auto flex gap-2">
          <Button variant="secondary" onClick={() => onAnswer(false)}>
            {t('shell.confirm.cancel')}
          </Button>
          <Button variant="danger" onClick={run} disabled={!confirmed}>
            {t('script.write.run', { operation })}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-sm" data-testid="shell-confirm">
        <p className="text-muted">{t('shell.confirm.paused')}</p>
        {write.kind === 'user' && (
          <p>
            {t(`shell.confirm.user.${write.operation}`, {
              name: write.name,
              database: write.database,
            })}
          </p>
        )}
        {write.kind === 'script' && <PreviewSummary preview={write.preview} />}
        {write.kind === 'pipeline' && (
          <WriteSummary
            preview={write.preview}
            target={`${write.preview.target.database}.${write.preview.target.collection}`}
          />
        )}
        {name && (
          <Field label={name.label}>
            {(control) => (
              <Input
                {...control}
                value={typed}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                onChange={(event) => setTyped(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') run();
                }}
              />
            )}
          </Field>
        )}
      </div>
    </Dialog>
  );
}
