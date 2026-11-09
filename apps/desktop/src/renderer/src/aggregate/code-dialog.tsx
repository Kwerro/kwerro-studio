// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { pipelineCode, type BsonType } from '@burrowly/core';
import { CODE_LANGUAGES, type CodeLanguage } from '@burrowly/shared';
import { Button, Dialog, cn } from '@burrowly/ui';
import type { CollectionTab } from '../browse/store';
import { errorMessage } from '../error-message';
import { t, type MessageKey } from '../i18n';
import { exportablePipeline } from './pipeline-state';

const TYPE_KEYS: Partial<Record<BsonType, MessageKey>> = {
  symbol: 'aggregate.code.type.symbol',
  dbPointer: 'aggregate.code.type.dbPointer',
  undefined: 'aggregate.code.type.undefined',
  date: 'aggregate.code.type.date',
};

/**
 * The tab's pipeline as code for a language's MongoDB driver. The code shown
 * is written here; Copy and Save send the pipeline's text to main, which
 * writes the code again itself and puts it on the clipboard or in the file
 * the user picks.
 */
export function PipelineCodeDialog({ tab, onClose }: { tab: CollectionTab; onClose: () => void }) {
  const [language, setLanguage] = useState<CodeLanguage>('node');
  const exportable = useMemo(() => exportablePipeline(tab.pipeline), [tab.pipeline]);
  const generated = useMemo(
    () =>
      exportable.ok
        ? pipelineCode(language, {
            database: tab.database,
            collection: tab.collection,
            stages: exportable.stages,
          })
        : undefined,
    [exportable, language, tab.database, tab.collection],
  );
  const send = useMutation({
    mutationFn: (destination: 'clipboard' | 'file') => {
      if (!exportable.ok) throw new Error('not exportable');
      return window.burrowly.aggregate.exportCode({
        database: tab.database,
        collection: tab.collection,
        pipeline: exportable.text,
        language,
        destination,
      });
    },
  });
  const choose = (next: CodeLanguage) => {
    send.reset();
    setLanguage(next);
  };

  let problem: string | undefined;
  if (!generated) problem = t('aggregate.code.invalid');
  else if (!generated.ok) {
    const key = TYPE_KEYS[generated.unsupported];
    problem = t('aggregate.code.unsupported', {
      what: key ? t(key) : generated.unsupported,
      language: t(`aggregate.code.language.${language}`),
    });
  }
  const code = generated?.ok ? generated.code : undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      size="lg"
      title={t('aggregate.code.title')}
      description={t('aggregate.code.description')}
      footer={
        <div className="ml-auto flex gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('edit.bulk.close')}
          </Button>
          <Button
            variant="secondary"
            disabled={!code || send.isPending}
            onClick={() => send.mutate('file')}
          >
            {t('aggregate.code.save')}
          </Button>
          <Button disabled={!code || send.isPending} onClick={() => send.mutate('clipboard')}>
            {t('aggregate.code.copy')}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <div
          role="group"
          aria-label={t('aggregate.code.language')}
          className="flex self-start rounded-md border border-control-border"
        >
          {CODE_LANGUAGES.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={language === option}
              onClick={() => choose(option)}
              className={cn(
                'px-2 py-0.5 text-xs first:rounded-l-md last:rounded-r-md focus-visible:outline-2 focus-visible:outline-focus',
                language === option ? 'bg-hover font-semibold' : 'text-muted hover:text-text',
              )}
            >
              {t(`aggregate.code.language.${option}`)}
            </button>
          ))}
        </div>
        {problem && (
          <p role="alert" className="text-danger">
            {problem}
          </p>
        )}
        {code && (
          <pre
            aria-label={t('aggregate.code.code')}
            // Scrollable, so it must take focus for keyboard users.
            tabIndex={0}
            className="max-h-96 overflow-auto rounded-md border border-border bg-surface p-3 font-mono text-xs focus-visible:outline-2 focus-visible:outline-focus"
          >
            {code}
          </pre>
        )}
        {send.isSuccess && send.data.written && (
          <p role="status" className="text-success">
            {send.data.path === null
              ? t('aggregate.code.copied')
              : t('aggregate.code.saved', { path: send.data.path })}
          </p>
        )}
        {send.isError && (
          <p role="alert" className="text-danger">
            {errorMessage(send.error)}
          </p>
        )}
      </div>
    </Dialog>
  );
}
