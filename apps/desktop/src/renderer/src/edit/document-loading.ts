// SPDX-License-Identifier: GPL-3.0-or-later

import { useQuery } from '@tanstack/react-query';
import { inlineLiteralText, type BsonValue } from '@burrowly/core';
import { cancellable } from '../browse/document-queries';

/** Where a document lives. */
export interface DocumentTarget {
  connectionId: string;
  database: string;
  collection: string;
}

/**
 * One whole document, read again by `_id` (so a projected result is edited
 * or cloned in full). Read fresh each time it is asked for; `data` is the
 * canonical Extended JSON, or undefined when no document has this `_id`.
 */
export function useDocumentById(target: DocumentTarget, id: BsonValue | undefined) {
  const idText = id === undefined ? '' : inlineLiteralText(id);
  return useQuery({
    queryKey: ['edit-document', target, idText] as const,
    queryFn: async ({ signal }) => {
      const page = await cancellable(signal, (requestId) =>
        window.burrowly.browse.find({
          requestId,
          ...target,
          sort: [],
          skip: 0,
          limit: 1,
          query: { filter: `{ _id: ${idText} }`, projection: '' },
        }),
      );
      return page.documents[0] ?? null;
    },
    enabled: id !== undefined,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
}
