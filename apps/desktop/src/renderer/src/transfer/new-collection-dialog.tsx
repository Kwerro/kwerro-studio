// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { checkCollectionName } from '@burrowly/core';
import { Button, Dialog, Field, Input } from '@burrowly/ui';
import { collectionKey, useBrowseUi } from '../browse/store';
import { collectionsQuery } from '../browse/queries';
import { t } from '../i18n';
import { useImportRequest } from './import-request';

const PROBLEMS = {
  invalid: 'import.newCollection.invalid',
  system: 'import.newCollection.system',
  tooLong: 'import.newCollection.tooLong',
} as const;

/**
 * Asks for the name of the collection an import creates, then opens its tab
 * with the import dialog showing. The collection is created by the import's
 * first write, so nothing is sent to the server here.
 */
export function NewCollectionDialog({
  connectionId,
  database,
  onClose,
}: {
  connectionId: string;
  database: string;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const listed = useQuery(collectionsQuery(connectionId, database)).data?.collections;
  const problem = checkCollectionName(database, name);
  const exists = listed?.some((entry) => entry.name === name) === true;
  const error = problem && problem !== 'empty' ? t(PROBLEMS[problem]) : undefined;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (problem) return;
    onClose();
    useBrowseUi
      .getState()
      .openTab({ connectionId, database, collection: name, type: 'collection' });
    useImportRequest.getState().request(collectionKey(connectionId, database, name));
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('import.newCollection.title')}
      description={t('import.newCollection.description', { database })}
      footer={
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t('import.newCollection.cancel')}
          </Button>
          <Button size="sm" disabled={problem !== undefined} onClick={() => submit()}>
            {t('import.newCollection.continue')}
          </Button>
        </div>
      }
    >
      <form onSubmit={submit}>
        <Field
          label={t('import.newCollection.name')}
          error={error}
          hint={exists ? t('import.newCollection.exists') : undefined}
        >
          {(control) => (
            <Input
              {...control}
              autoComplete="off"
              spellCheck={false}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
