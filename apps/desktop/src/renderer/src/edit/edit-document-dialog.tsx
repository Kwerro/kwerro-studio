// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  documentId,
  inlineLiteralText,
  literalText,
  parseCanonical,
  parseDocumentText,
  sameValue,
  type BsonValue,
} from '@burrowly/core';
import type { UpdateOutcome } from '@burrowly/shared';
import { Button, ConfirmDialog, Dialog } from '@burrowly/ui';
import { cancellable } from '../browse/document-queries';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { QueryEditor } from '../query/query-editor';
import { syntaxErrorText } from '../query/query-state';

/** Where the document lives. */
export interface DocumentTarget {
  connectionId: string;
  database: string;
  collection: string;
}

export interface EditDocumentDialogProps {
  target: DocumentTarget;
  /** The `_id` of the document to edit. */
  id: BsonValue;
  onClose: () => void;
  /** After a save: refresh what is shown and say what happened. */
  onDone: (outcome: Extract<UpdateOutcome, 'saved' | 'unchanged'>) => void;
}

/**
 * The whole document, fetched again by `_id` (so a projected result is
 * edited in full), as editable shell-style text. Saving sends the text as
 * read and as edited; main works out what changed and writes only that,
 * and only if nobody changed those fields meanwhile.
 */
export function EditDocumentDialog({ target, id, onClose, onDone }: EditDocumentDialogProps) {
  const idText = inlineLiteralText(id);
  const loaded = useQuery({
    queryKey: ['edit-document', target, idText] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.browse.find({
          requestId,
          ...target,
          sort: [],
          skip: 0,
          limit: 1,
          query: { filter: `{ _id: ${idText} }`, projection: '' },
        }),
      ),
    // Read fresh each time the dialog opens or the user reloads.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const original = loaded.data?.documents[0];
  const initialText = useMemo(
    () => (original === undefined ? '' : literalText(parseCanonical(original))),
    [original],
  );
  const [text, setText] = useState(initialText);
  // A (re)load replaces the text; adjusted while rendering, as React recommends.
  const [loadedText, setLoadedText] = useState(initialText);
  if (loadedText !== initialText) {
    setLoadedText(initialText);
    setText(initialText);
  }

  const parsed = useMemo(() => parseDocumentText(text), [text]);
  const problems = parsed.ok
    ? []
    : [{ error: parsed.error, message: syntaxErrorText(parsed.error, text) }];
  const editedId = parsed.ok ? documentId(parsed.value) : undefined;
  const dirty = text !== initialText;

  /** The text waiting for the user to confirm its new `_id`. */
  const [idChangeText, setIdChangeText] = useState<string | null>(null);
  const [askDiscard, setAskDiscard] = useState(false);
  const save = useMutation({
    mutationFn: ({ edited, confirmIdChange }: { edited: string; confirmIdChange: boolean }) =>
      window.burrowly.edit.updateDocument({
        ...target,
        original: original ?? '',
        edited,
        confirmIdChange,
      }),
    onSuccess: ({ outcome }) => {
      if (outcome === 'saved' || outcome === 'unchanged') onDone(outcome);
    },
  });
  const outcome = save.data?.outcome;
  const stuck = outcome === 'conflict' || outcome === 'gone';

  const canSave =
    original !== undefined && parsed.ok && editedId !== undefined && !save.isPending && !stuck;
  /** Saves this text: the editor's own on Ctrl/Cmd+S, which may be ahead of `text`. */
  const requestSave = (current: string) => {
    if (original === undefined || save.isPending || stuck) return;
    const result = parseDocumentText(current);
    const newId = result.ok ? documentId(result.value) : undefined;
    if (!newId) return;
    if (sameValue(newId, id)) save.mutate({ edited: current, confirmIdChange: false });
    else setIdChangeText(current);
  };
  const requestClose = () => {
    if (dirty && !save.isSuccess) setAskDiscard(true);
    else onClose();
  };
  const reload = () => {
    save.reset();
    void loaded.refetch();
  };

  let status: string | null = null;
  if (loaded.isPending) status = t('edit.document.loading');
  else if (loaded.isError)
    status = t('edit.document.loadFailed', { message: errorMessage(loaded.error) });
  else if (original === undefined) status = t('edit.document.missing');

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => !open && requestClose()}
        size="lg"
        title={t('edit.document.title')}
        description={t('edit.document.hint')}
        footer={
          <>
            {save.isError && (
              <p role="alert" className="mr-auto text-sm text-danger">
                {t('edit.document.failed', { message: errorMessage(save.error) })}
              </p>
            )}
            {stuck && (
              <p role="alert" className="mr-auto text-sm text-danger">
                {t(outcome === 'conflict' ? 'edit.document.conflict' : 'edit.document.gone')}
              </p>
            )}
            {!save.isError && !stuck && parsed.ok && editedId === undefined && (
              <p role="alert" className="mr-auto text-sm text-danger">
                {t('edit.document.needsId')}
              </p>
            )}
            <div className="ml-auto flex gap-2">
              {outcome === 'conflict' && (
                <Button variant="secondary" onClick={reload}>
                  {t('edit.document.reload')}
                </Button>
              )}
              <Button variant="secondary" onClick={requestClose}>
                {t('edit.document.cancel')}
              </Button>
              <Button onClick={() => requestSave(text)} disabled={!canSave}>
                {save.isPending ? t('edit.document.saving') : t('edit.document.save')}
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
            // A reload replaces the text and its undo history.
            key={original}
            value={text}
            onChange={setText}
            onRun={() => undefined}
            onSave={requestSave}
            label={t('edit.document.label')}
            placeholder=""
            problems={problems}
            minLines={12}
            maxLines={24}
            lineNumbers
          />
        )}
      </Dialog>
      <ConfirmDialog
        open={idChangeText !== null}
        onOpenChange={(open) => !open && setIdChangeText(null)}
        title={t('edit.idChange.title')}
        description={t('edit.idChange.description')}
        confirmLabel={t('edit.idChange.confirm')}
        cancelLabel={t('edit.document.cancel')}
        onConfirm={() =>
          idChangeText !== null && save.mutate({ edited: idChangeText, confirmIdChange: true })
        }
        destructive
      />
      <ConfirmDialog
        open={askDiscard}
        onOpenChange={setAskDiscard}
        title={t('edit.discard.title')}
        description={t('edit.discard.description')}
        confirmLabel={t('edit.discard.confirm')}
        cancelLabel={t('edit.discard.keep')}
        onConfirm={onClose}
        destructive
      />
    </>
  );
}
