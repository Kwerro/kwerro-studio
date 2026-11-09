// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH } from '../query/query';
import { JobInfoSchema } from './jobs';

/*
 * GridFS: a bucket is a `<bucket>.files` collection with its `<bucket>.chunks`.
 * Files are listed through `browse:find` on `<bucket>.files`; these channels
 * move their bytes, as jobs through a data host, show a preview, and delete.
 * Paths stay in main: the renderer gets a chosen file's id and name only.
 */

/** The text a preview shows at most, and the largest image it shows. */
export const GRIDFS_PREVIEW_TEXT_BYTES = 256 * 1024;
export const GRIDFS_PREVIEW_IMAGE_BYTES = 4 * 1024 * 1024;
/** At most this many files are deleted at once. */
export const GRIDFS_MAX_DELETE = 1_000;

/** A bucket's name: `fs` in `fs.files` and `fs.chunks`. */
export const BucketNameSchema = z
  .string()
  .min(1)
  .max(120)
  .refine((name) => !name.includes('$') && !name.includes('\0') && !name.startsWith('system.'), {
    message: 'Not a bucket name.',
  });

/** A file's `_id`, as canonical Extended JSON. */
const FileIdSchema = z.string().min(1).max(2_048);

const BucketSchema = z.strictObject({
  connectionId: z.uuid(),
  database: DatabaseNameSchema,
  bucket: BucketNameSchema,
});

export const GridfsChooseFileRequestSchema = z.strictObject({});
export const GridfsChooseFileResponseSchema = z.object({
  /** Null when the user closed the Open dialog. */
  source: z
    .object({
      sourceId: z.uuid(),
      name: z.string().max(1_024),
      size: z.number().int().nonnegative(),
    })
    .nullable(),
});
export type GridfsChooseFileResponse = z.infer<typeof GridfsChooseFileResponseSchema>;

/** Uploads a chosen file into a bucket, as a job. Refused on read-only connections. */
export const GridfsUploadRequestSchema = BucketSchema.extend({
  sourceId: z.uuid(),
  /** The name stored in the file's document. */
  filename: z.string().min(1).max(1_024),
  /** An optional metadata document, as literal text. */
  metadata: z.string().max(QUERY_TEXT_MAX_LENGTH).optional(),
});
export type GridfsUploadRequest = z.infer<typeof GridfsUploadRequestSchema>;

export const GridfsJobResponseSchema = z.object({
  /** Null when the user closed the Save dialog. */
  job: JobInfoSchema.nullable(),
});
export type GridfsJobResponse = z.infer<typeof GridfsJobResponseSchema>;

/** Saves one file to disk, as a job, after main's Save dialog. */
export const GridfsDownloadRequestSchema = BucketSchema.extend({ fileId: FileIdSchema });
export type GridfsDownloadRequest = z.infer<typeof GridfsDownloadRequestSchema>;

export const GridfsPreviewRequestSchema = BucketSchema.extend({ fileId: FileIdSchema });
export type GridfsPreviewRequest = z.infer<typeof GridfsPreviewRequestSchema>;

export const GridfsPreviewResponseSchema = z.discriminatedUnion('kind', [
  /** The start of a file that reads as UTF-8 text. */
  z.object({
    kind: z.literal('text'),
    text: z.string().max(GRIDFS_PREVIEW_TEXT_BYTES),
    cut: z.boolean(),
  }),
  /** A PNG, JPEG, GIF or WebP, known by its first bytes, as a data URL. */
  z.object({
    kind: z.literal('image'),
    mime: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
    dataUrl: z.string().max(Math.ceil((GRIDFS_PREVIEW_IMAGE_BYTES * 4) / 3) + 64),
  }),
  /** Neither, or too large for an image. */
  z.object({ kind: z.literal('none'), reason: z.enum(['binary', 'tooLarge', 'empty']) }),
]);
export type GridfsPreviewResponse = z.infer<typeof GridfsPreviewResponseSchema>;

/**
 * Deletes files: each one's document first, then its chunks, as the GridFS
 * spec says. Several files need the bucket's name typed. Refused on
 * read-only connections.
 */
export const GridfsDeleteRequestSchema = BucketSchema.extend({
  fileIds: z.array(FileIdSchema).min(1).max(GRIDFS_MAX_DELETE),
  confirmation: z.string().max(200).optional(),
});
export type GridfsDeleteRequest = z.infer<typeof GridfsDeleteRequestSchema>;

export const GridfsDeleteResponseSchema = z.object({
  files: z.number().int().nonnegative(),
  chunks: z.number().int().nonnegative(),
});
export type GridfsDeleteResponse = z.infer<typeof GridfsDeleteResponseSchema>;

/** What main asks a data host to write: the chunks it sends, in order, into `path`. */
export const GridfsDownloadTaskInputSchema = z.strictObject({
  path: z.string().min(1).max(4_096),
  /** The file's length; the host stops at a byte more. */
  length: z.number().int().nonnegative(),
});
export type GridfsDownloadTaskInput = z.infer<typeof GridfsDownloadTaskInputSchema>;

export const GridfsDownloadTaskSummarySchema = z.object({
  bytes: z.number().int().nonnegative(),
  pieces: z.number().int().nonnegative(),
});
export type GridfsDownloadTaskSummary = z.infer<typeof GridfsDownloadTaskSummarySchema>;

/** What main asks a data host to read: `path`, in pieces of `chunkSize`. */
export const GridfsUploadTaskInputSchema = z.strictObject({
  path: z.string().min(1).max(4_096),
  chunkSize: z
    .number()
    .int()
    .min(1)
    .max(15 * 1024 * 1024),
  /** The size main saw when the file was chosen; another size fails the job. */
  size: z.number().int().nonnegative(),
});
export type GridfsUploadTaskInput = z.infer<typeof GridfsUploadTaskInputSchema>;

export const GridfsUploadTaskSummarySchema = GridfsDownloadTaskSummarySchema;
export type GridfsUploadTaskSummary = GridfsDownloadTaskSummary;
