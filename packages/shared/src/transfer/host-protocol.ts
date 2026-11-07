// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/*
 * The messages between main and a data host, the utility process that reads
 * and writes files for one job. The driver and credentials stay in main, and
 * documents cross as batches of BSON bytes. Main treats the host as
 * untrusted, because it parses files from anyone: every message is checked
 * here, and one that does not fit ends the job.
 */

/** A batch closes at this many documents or bytes, whichever comes first. */
export const DATA_BATCH_MAX_DOCUMENTS = 1000;
export const DATA_BATCH_MAX_BYTES = 4 * 1024 * 1024;
/** Only a batch of one large document may pass the size above: the server's limit. */
export const DATA_BATCH_LARGEST_BYTES = 16 * 1024 * 1024 + 16 * 1024;
/** Batches either side may have in flight. Past it, the sender waits. */
export const DATA_CREDIT_WINDOW = 4;

/** Codes only, so that a host cannot pass text from a file through an error. */
const CodeSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/);
const CountSchema = z.number().int().nonnegative();
const PositiveSchema = z.number().int().positive();

/** Where a fault is in a file: numbers only. */
export const DataPositionSchema = z.strictObject({
  document: CountSchema,
  line: PositiveSchema.optional(),
  column: PositiveSchema.optional(),
  offset: CountSchema.optional(),
});
export type DataPosition = z.infer<typeof DataPositionSchema>;

/** One thing wrong in a file: where, and a code. */
export const DataFaultSchema = DataPositionSchema.extend({ code: CodeSchema });
export type DataFault = z.infer<typeof DataFaultSchema>;

const BatchSchema = z.strictObject({
  type: z.literal('batch'),
  /** Counts from 0: nothing may be lost or repeated. */
  seq: CountSchema,
  documents: PositiveSchema.max(DATA_BATCH_MAX_DOCUMENTS),
  bytes: z.instanceof(Uint8Array),
  /** From a file: the first document's place in it. The others follow with no gap. */
  first: PositiveSchema.optional(),
  /** To a dump: which of its sections this is for. They come in order. */
  section: CountSchema.optional(),
});
export type DataBatchMessage = z.infer<typeof BatchSchema>;
export type DataBatch = Pick<DataBatchMessage, 'documents' | 'bytes' | 'first' | 'section'>;

const EndBatchesSchema = z.strictObject({ type: z.literal('endBatches') });
const CreditSchema = z.strictObject({
  type: z.literal('credit'),
  count: PositiveSchema.max(DATA_CREDIT_WINDOW),
});

export const DataHostRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), task: CodeSchema, input: z.unknown() }),
  BatchSchema,
  EndBatchesSchema,
  CreditSchema,
  z.strictObject({ type: z.literal('cancel') }),
]);
export type DataHostRequest = z.infer<typeof DataHostRequestSchema>;

export const DataProgressSchema = z.strictObject({
  documents: CountSchema,
  bytes: CountSchema,
  /** The whole job's size, when it is known. */
  totalBytes: CountSchema.optional(),
});
export type DataProgress = z.infer<typeof DataProgressSchema>;

export const DataHostMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready') }),
  /** Sent on a timer, so that main can tell a stuck host from a slow one. */
  z.strictObject({ type: z.literal('alive') }),
  z.strictObject({ type: z.literal('progress'), progress: DataProgressSchema }),
  BatchSchema,
  EndBatchesSchema,
  CreditSchema,
  /** The summary's shape belongs to the task; main checks it against that. */
  z.strictObject({ type: z.literal('done'), summary: z.unknown() }),
  z.strictObject({
    type: z.literal('failed'),
    code: CodeSchema,
    position: DataPositionSchema.optional(),
  }),
]);
export type DataHostMessage = z.infer<typeof DataHostMessageSchema>;
