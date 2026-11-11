// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

/**
 * Connection files, to move saved connections between machines and tools:
 * - `burrowly`: Burrowly's own JSON, every setting (SSH tunnels, folders, colours);
 * - `compass`: MongoDB Compass's "Compass Connections" JSON (a connection string per entry);
 * - `uris`: connection strings, one per line, which mongosh and most other clients read.
 * Secrets go in a file only when the user asks, and then in plain text.
 */
export const connectionFileFormats = ['burrowly', 'compass', 'uris'] as const;
export type ConnectionFileFormat = (typeof connectionFileFormats)[number];

/** The largest connection file read, in bytes. */
export const CONNECTION_FILE_MAX_BYTES = 4 * 1024 * 1024;
/** The most connections one file exports or imports. */
export const CONNECTION_FILE_MAX_ENTRIES = 1000;

export const ConnectionExportRequestSchema = z.strictObject({
  ids: z.array(z.uuid()).min(1).max(CONNECTION_FILE_MAX_ENTRIES),
  format: z.enum(connectionFileFormats),
  /** Writes saved passwords and other secrets into the file, in plain text. */
  includeSecrets: z.boolean(),
});
export type ConnectionExportRequest = z.infer<typeof ConnectionExportRequestSchema>;

export const ConnectionExportResponseSchema = z.object({
  /** Where the file was written; null when the Save dialog was cancelled. */
  path: z.string().max(4096).nullable(),
  count: z.number().int().nonnegative(),
  /** Connections whose SSH tunnel or other settings the format cannot hold. */
  lossy: z.number().int().nonnegative(),
});
export type ConnectionExportResponse = z.infer<typeof ConnectionExportResponseSchema>;

export const ConnectionImportRequestSchema = z.undefined();

export const connectionImportProblems = ['invalid', 'unsupported', 'tooMany'] as const;
export type ConnectionImportProblem = (typeof connectionImportProblems)[number];

export const ConnectionImportResponseSchema = z.object({
  /** The file read; null when the Open dialog was cancelled. */
  path: z.string().max(4096).nullable(),
  format: z.enum(connectionFileFormats).nullable(),
  imported: z.number().int().nonnegative(),
  /** Imported, but the file's secrets were encrypted (Compass passphrase) and left out. */
  withoutSecrets: z.number().int().nonnegative(),
  /** Imported under a new name because the name was taken. */
  renamed: z.number().int().nonnegative(),
  /** Entries not imported, by their name or line, with why. */
  skipped: z
    .array(
      z.object({
        entry: z.string().max(200),
        problem: z.enum(connectionImportProblems),
      }),
    )
    .max(CONNECTION_FILE_MAX_ENTRIES + 1),
});
export type ConnectionImportResponse = z.infer<typeof ConnectionImportResponseSchema>;
