// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo } from 'react';
import { literalText, parseCanonical, type BsonValue } from '@burrowly/core';
import { Button, Dialog } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { QueryEditor } from '../query/query-editor';
import { useDocumentById, type DocumentTarget } from './document-loading';

export interface ViewDocumentDialogProps {
  target: DocumentTarget;
  /** The document as the page shows it. */
  document: BsonValue;
  /** Its `_id`: when given, the whole document is read again (a projected result in full). */
  id: BsonValue | undefined;
  onClose: () => void;
}

/**
 * The whole document as shell-style text that can be read, searched and
 * selected but not changed. Nothing here writes, so it opens on read-only
 * connections too.
 */
export function ViewDocumentDialog({ target, document, id, onClose }: ViewDocumentDialogProps) {
  const loaded = useDocumentById(target, id);
  const text = useMemo(() => {
    if (id === undefined) return literalText(document);
    return loaded.data ? literalText(parseCanonical(loaded.data)) : '';
  }, [document, id, loaded.data]);

  let status: string | null = null;
  if (id !== undefined) {
    if (loaded.isPending) status = t('edit.document.loading');
    else if (loaded.isError)
      status = t('edit.document.loadFailed', { message: errorMessage(loaded.error) });
    else if (!loaded.data) status = t('edit.document.missing');
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      size="lg"
      title={t('view.document.title')}
      description={t(id === undefined ? 'view.document.hintPage' : 'view.document.hint')}
      footer={
        <Button className="ml-auto" variant="secondary" onClick={onClose}>
          {t('view.document.close')}
        </Button>
      }
    >
      {status !== null ? (
        <p role="status" className="text-sm text-muted">
          {status}
        </p>
      ) : (
        <QueryEditor
          search
          key={text}
          value={text}
          onChange={() => undefined}
          onRun={() => undefined}
          label={t('edit.document.label')}
          placeholder=""
          minLines={12}
          maxLines={24}
          lineNumbers
          readOnly
        />
      )}
    </Dialog>
  );
}
