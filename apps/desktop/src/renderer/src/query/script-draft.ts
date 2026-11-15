// SPDX-License-Identifier: GPL-3.0-or-later

import { isPlainFind, parseQueryScripts, queryScriptText } from '@burrowly/core';
import { emptyQuery, type Query } from '@burrowly/shared';

/**
 * Fields mode and Script mode each keep their own text in a tab. Switching
 * carries a query across only when the other side loses nothing by it: a
 * script that is empty, or one plain find on the tab's collection, is the
 * same query as Fields can hold. Anything more (several queries, other
 * methods or collections, a script that does not parse) stays as typed, and
 * the other mode shows its own query.
 */

/** The script as a Fields query, or null when Fields cannot hold all of it. */
export function scriptAsDraft(script: string, collection: string): Query | null {
  const { statements, errors } = parseQueryScripts(script);
  if (errors.length > 0 || statements.length > 1) return null;
  const [statement] = statements;
  if (!statement) return emptyQuery;
  const { query } = statement;
  if (!isPlainFind(statement) || !query) return null;
  if ((query.collection?.name ?? collection) !== collection) return null;
  const { filter, projection, sort, skip, limit } = query;
  return { filter, projection, sort, skip, limit };
}

/**
 * The script Script mode shows after Fields: the fields written as a chain
 * when the script held no more than Fields can, otherwise the script as typed.
 */
export function scriptAfterFields(script: string, draft: Query, collection: string): string {
  return scriptAsDraft(script, collection) === null ? script : queryScriptText(draft, collection);
}
