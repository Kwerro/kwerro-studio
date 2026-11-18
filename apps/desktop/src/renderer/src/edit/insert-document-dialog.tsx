// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  literalText,
  parseCanonical,
  parseDocumentText,
  type BsonDocument,
  type BsonValue,
} from '@burrowly/core';
import { Button, ConfirmDialog, Dialog } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { QueryEditor } from '../query/query-editor';
import { syntaxErrorText } from '../query/query-state';
import { useDocumentById, type DocumentTarget } from './document-loading';

const EMPTY_DOCUMENT = '{\n  \n}';

/** A copy of a document without its `_id`, so the new one gets its own. */
function withoutId(document: BsonValue): BsonDocument {
  const fields = document.type === 'document' ? document.fields : [];
  return { type: 'document', fields: fields.filter(([key]) => key !== '_id') };
}

/**
 * Writes a new document, from scratch or as a copy of another (`cloneOf`,
 * read again in full by `_id`). Without an `_id`, main gives it an ObjectId.
 */
export function InsertDocumentDialog({
  target,
  cloneOf,
  onClose,
  onDone,
}: {
  target: DocumentTarget;
  cloneOf?: BsonValue;
  onClose: () => void;
  /** After the insert, with the id that undoes it. */
  onDone: (undoId: string) => void;
}) {
  const source = useDocumentById(target, cloneOf);
  const initialText = useMemo(() => {
    if (cloneOf === undefined) return EMPTY_DOCUMENT;
    return source.data ? literalText(withoutId(parseCanonical(source.data))) : null;
  }, [cloneOf, source.data]);
  const [text, setText] = useState(initialText ?? '');
  // The copy arrives after the dialog opened; adjusted while rendering, as React recommends.
  const [loadedText, setLoadedText] = useState(initialText);
  if (loadedText !== initialText) {
    setLoadedText(initialText);
    setText(initialText ?? '');
  }

  // Inside the braces of a new document; a copy starts at the top.
  const cursor = useMemo(() => (cloneOf === undefined ? { offset: 4 } : undefined), [cloneOf]);
  const parsed = useMemo(() => parseDocumentText(text), [text]);
  const problems = parsed.ok
    ? []
    : [{ error: parsed.error, message: syntaxErrorText(parsed.error, text) }];
  const [askDiscard, setAskDiscard] = useState(false);
  const insert = useMutation({
    mutationFn: (document: string) => window.burrowly.edit.insertDocument({ ...target, document }),
    onSuccess: ({ undoId }) => onDone(undoId),
  });

  const requestInsert = (current: string) => {
    if (initialText === null || insert.isPending || !parseDocumentText(current).ok) return;
    insert.mutate(current);
  };
  const requestClose = () => {
    if (initialText !== null && text !== initialText) setAskDiscard(true);
    else onClose();
  };

  let status: string | null = null;
  if (cloneOf !== undefined) {
    if (source.isPending) status = t('edit.document.loading');
    else if (source.isError) {
      status = t('edit.document.loadFailed', { message: errorMessage(source.error) });
    } else if (source.data === null) status = t('edit.document.missing');
  }

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => !open && requestClose()}
        size="lg"
        title={t(cloneOf === undefined ? 'edit.insert.title' : 'edit.clone.title')}
        description={t('edit.insert.hint')}
        footer={
          <>
            {insert.isError && (
              <p role="alert" className="mr-auto text-sm text-danger">
                {t('edit.insert.failed', { message: errorMessage(insert.error) })}
              </p>
            )}
            <div className="ml-auto flex gap-2">
              <Button variant="secondary" onClick={requestClose}>
                {t('edit.document.cancel')}
              </Button>
              <Button
                onClick={() => requestInsert(text)}
                disabled={initialText === null || !parsed.ok || insert.isPending}
              >
                {insert.isPending ? t('edit.insert.inserting') : t('edit.insert.submit')}
              </Button>
            </div>
          </>
        }
      >
        {status !== null ? (
          <p role="status" className="text-sm text-muted">
            {status}
          </p>
        ) : (
          <QueryEditor
            autoBraces
            search
            value={text}
            onChange={setText}
            onRun={() => undefined}
            onSave={requestInsert}
            label={t('edit.document.label')}
            placeholder=""
            problems={problems}
            cursor={cursor}
            minLines={12}
            maxLines={24}
            lineNumbers
          />
        )}
      </Dialog>
      <ConfirmDialog
        open={askDiscard}
        onOpenChange={setAskDiscard}
        title={t('edit.discard.title')}
        description={t('edit.discard.insert')}
        confirmLabel={t('edit.discard.confirm')}
        cancelLabel={t('edit.discard.keep')}
        onConfirm={onClose}
        destructive
      />
    </>
  );
}
