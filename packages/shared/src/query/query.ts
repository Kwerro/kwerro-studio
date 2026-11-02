// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/** The longest filter, projection or sort text accepted. */
export const QUERY_TEXT_MAX_LENGTH = 65_536;

const QueryTextSchema = z.string().max(QUERY_TEXT_MAX_LENGTH);
const CountSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * A query as typed in the query bar. The texts cross IPC as typed; the main
 * process parses them (it never takes a parsed query from the renderer).
 * Empty text means no filter, projection or sort.
 */
export const QuerySchema = z.strictObject({
  filter: QueryTextSchema,
  projection: QueryTextSchema,
  sort: QueryTextSchema,
  skip: CountSchema,
  /** 0 means no limit. */
  limit: CountSchema,
});
export type Query = z.infer<typeof QuerySchema>;

export const emptyQuery: Query = { filter: '', projection: '', sort: '', skip: 0, limit: 0 };

/**
 * A Script-mode find with cursor options (`hint`, `collation`, …), as
 * written. When present, main parses it again and reads the filter,
 * projection and options from it, ignoring the filter and projection
 * fields.
 */
export const ScriptTextSchema = QueryTextSchema.optional();

/**
 * What `browse:find` needs from a query. Sort, skip and limit are not here:
 * the page's own sort pairs, skip and limit already carry them.
 */
export const FindQuerySchema = QuerySchema.pick({ filter: true, projection: true }).extend({
  script: ScriptTextSchema,
});
export type FindQuery = z.infer<typeof FindQuerySchema>;

/** What `browse:count` needs: which documents the query selects, within its skip and limit. */
export const CountQuerySchema = QuerySchema.pick({ filter: true, skip: true, limit: true }).extend({
  script: ScriptTextSchema,
});
export type CountQuery = z.infer<typeof CountQuerySchema>;
