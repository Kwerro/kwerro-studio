// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { CollectionNameSchema, DatabaseNameSchema } from '../browse/namespaces';
import { QUERY_TEXT_MAX_LENGTH } from '../query/query';

/** Languages a pipeline can be exported to, with each one's official MongoDB driver. */
export const CODE_LANGUAGES = ['node', 'python', 'java', 'csharp'] as const;
export const CodeLanguageSchema = z.enum(CODE_LANGUAGES);
export type CodeLanguage = z.infer<typeof CodeLanguageSchema>;

/** The file a language's code is saved to by default; Java needs it to match the class. */
export const CODE_FILES: Record<CodeLanguage, { name: string; fileName: string }> = {
  node: { name: 'JavaScript', fileName: 'pipeline.mjs' },
  python: { name: 'Python', fileName: 'pipeline.py' },
  java: { name: 'Java', fileName: 'Pipeline.java' },
  csharp: { name: 'C#', fileName: 'Pipeline.cs' },
};

/**
 * A pipeline as code. Main reads the pipeline's text again and writes the
 * code itself, to the clipboard or to a file the user picks in main's Save
 * dialog; the renderer never sends code or a path.
 */
export const PipelineExportCodeRequestSchema = z.strictObject({
  database: DatabaseNameSchema,
  collection: CollectionNameSchema,
  /** The pipeline's text, stages that are off commented out. */
  pipeline: z.string().max(QUERY_TEXT_MAX_LENGTH),
  language: CodeLanguageSchema,
  destination: z.enum(['clipboard', 'file']),
});
export type PipelineExportCodeRequest = z.infer<typeof PipelineExportCodeRequestSchema>;

export const PipelineExportCodeResponseSchema = z.object({
  /** False when the Save dialog was closed. */
  written: z.boolean(),
  /** Where the code was saved; null for the clipboard. */
  path: z.string().nullable(),
});
export type PipelineExportCodeResponse = z.infer<typeof PipelineExportCodeResponseSchema>;
