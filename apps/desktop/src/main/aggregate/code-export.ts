// SPDX-License-Identifier: GPL-3.0-or-later

import { rename, rm, writeFile } from 'node:fs/promises';
import { pipelineCode, type BsonType } from '@burrowly/core';
import {
  CODE_FILES,
  type CodeLanguage,
  type IpcParsedRequest,
  type PipelineExportCodeResponse,
} from '@burrowly/shared';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { parsedStages } from './read-pipeline';

/** Values some language cannot write, as the user knows them. */
const TYPE_NAMES: Partial<Record<BsonType, string>> = {
  symbol: 'a Symbol',
  dbPointer: 'a DBPointer',
  undefined: 'an undefined value',
  date: 'a date outside the range JavaScript can hold',
};

/**
 * A pipeline's text as a program for a language's driver. Main reads the
 * text again rather than taking code from the renderer. Nothing is run.
 */
export function generatePipelineCode({
  database,
  collection,
  pipeline,
  language,
}: Pick<
  IpcParsedRequest<'aggregate:export-code'>,
  'database' | 'collection' | 'pipeline' | 'language'
>): string {
  const result = pipelineCode(language, { database, collection, stages: parsedStages(pipeline) });
  if (!result.ok) {
    const what = TYPE_NAMES[result.unsupported] ?? 'a value';
    throw new UserFacingError(
      'INVALID_QUERY',
      `This pipeline holds ${what}, which ${CODE_FILES[language].name} code cannot write.`,
    );
  }
  return result.code;
}

export interface CodeExportDeps {
  writeClipboard: (text: string) => Promise<void>;
  /** Shows the native Save dialog for a language's file; null when cancelled. */
  chooseFile: (language: CodeLanguage) => Promise<string | null>;
  logger: Logger;
}

/**
 * Copies a pipeline's code to the clipboard, or saves it to the file the
 * user picks. The file is written as `.partial` and renamed once complete.
 * Logs the language and stage count, never the code or the path.
 */
export async function exportPipelineCode(
  request: IpcParsedRequest<'aggregate:export-code'>,
  deps: CodeExportDeps,
): Promise<PipelineExportCodeResponse> {
  // Before the dialog: a pipeline that cannot be written never asks for a file.
  const code = generatePipelineCode(request);
  const done = () =>
    deps.logger.info('aggregate.code_exported', {
      language: request.language,
      destination: request.destination,
    });
  if (request.destination === 'clipboard') {
    await deps.writeClipboard(code);
    done();
    return { written: true, path: null };
  }
  const path = await deps.chooseFile(request.language);
  if (!path) return { written: false, path: null };
  const partial = `${path}.partial`;
  try {
    await writeFile(partial, code, 'utf8');
    await rename(partial, path);
  } catch (error: unknown) {
    await rm(partial, { force: true });
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
    throw new UserFacingError('INTERNAL', `The file could not be written (${code}).`);
  }
  done();
  return { written: true, path };
}
