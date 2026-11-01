// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonDocument, BsonValue } from '../ejson/value';
import type { QueryParseResult } from '../query/errors';
import { keyText } from '../query/format';
import {
  parseQueryPipeline,
  parseQueryValue,
  type QueryParseOptions,
  type StageSpan,
} from '../query/parse';

/*
 * A pipeline as the builder edits it: stages, each an operator and the text
 * of its body, and each on or off. As one text (raw mode, history, IPC) it
 * is an array of stages; a stage that is off is written commented out with
 * `//`, so commenting out a stage in raw text turns it off.
 *
 *   [
 *     { $match: { status: "A" } },
 *     // { $limit: 5 },
 *   ]
 */

export interface PipelineStage {
  /** Such as `$match`. */
  operator: string;
  /** The body as written: `{ status: "A" }`, `5`, `"$tags"`. */
  body: string;
  enabled: boolean;
}

/** A stage read from text, with its parsed document. */
export interface ParsedStage extends PipelineStage {
  document: BsonDocument;
}

export interface ParsedPipeline {
  stages: ParsedStage[];
  /** Comments that are not stages; editing stage by stage loses them. */
  otherComments: number;
}

/** The text of a stage: `{ $match: { status: "A" } }`. */
export function stageText({ operator, body }: Pick<PipelineStage, 'operator' | 'body'>): string {
  return `{ ${keyText(operator)}: ${indent(body.trim(), '  ')} }`;
}

/**
 * The pipeline as one text, every stage on its own lines, those that are
 * off commented out. `parsePipeline` reads it back to the same stages.
 */
export function pipelineText(stages: PipelineStage[]): string {
  if (stages.length === 0) return '[]';
  const lines = stages.map((stage) => {
    const text = `${indent(stageText(stage), '  ')},`;
    return stage.enabled
      ? `  ${text}`
      : text
          .split('\n')
          .map((line, index) => `  // ${index === 0 ? line : line.slice(2)}`)
          .join('\n');
  });
  return `[\n${lines.join('\n')}\n]`;
}

/** The pipeline of the enabled stages only, as the server runs it. */
export function enabledPipelineText(stages: PipelineStage[]): string {
  return pipelineText(stages.filter((stage) => stage.enabled));
}

/** Reads one stage's body as the builder holds it; errors point into the body. */
export function parseStageBody(
  body: string,
  options: QueryParseOptions = {},
): QueryParseResult<BsonValue> {
  return parseQueryValue(body, options);
}

/**
 * Reads a pipeline's text into its stages. Comments between stages that
 * read as stages are the stages that are off; other comments are counted.
 */
export function parsePipeline(
  text: string,
  options: QueryParseOptions = {},
): QueryParseResult<ParsedPipeline> {
  const parsed = parseQueryPipeline(text, options);
  if (!parsed.ok) return parsed;
  const stages: ParsedStage[] = [];
  let otherComments = 0;
  const readGap = (start: number, end: number) => {
    for (const run of commentRuns(text.slice(start, end))) {
      const disabled = run.lines ? disabledStages(run.text, options) : undefined;
      if (disabled) stages.push(...disabled);
      else otherComments += 1;
    }
  };
  let gapStart = 0;
  for (const span of parsed.value.stages) {
    readGap(gapStart, span.start);
    stages.push(stageFrom(text, span, true));
    gapStart = span.end;
  }
  readGap(gapStart, text.length);
  return { ok: true, value: { stages, otherComments } };
}

function stageFrom(text: string, span: StageSpan, enabled: boolean): ParsedStage {
  const { key, valueStart, valueEnd } = span.field;
  return {
    operator: key,
    body: dedent(text.slice(valueStart, valueEnd)),
    enabled,
    document: span.document,
  };
}

/** Commented-out stages: the text of a run of `//` lines, read as a pipeline. */
function disabledStages(text: string, options: QueryParseOptions): ParsedStage[] | undefined {
  const wrapped = `[\n${text}\n]`;
  const parsed = parseQueryPipeline(wrapped, options);
  if (!parsed.ok || parsed.value.stages.length === 0) return undefined;
  return parsed.value.stages.map((span) => stageFrom(wrapped, span, false));
}

interface CommentRun {
  /** Whether the run is `//` lines (only those can hold stages that are off). */
  lines: boolean;
  /** For line comments: their text without the slashes. */
  text: string;
}

/**
 * The comments in text between stages, which holds nothing else but space,
 * commas and brackets. Consecutive `//` lines form one run.
 */
function commentRuns(gap: string): CommentRun[] {
  const runs: CommentRun[] = [];
  let lines: string[] | undefined;
  const close = () => {
    if (lines) runs.push({ lines: true, text: lines.join('\n') });
    lines = undefined;
  };
  let pos = 0;
  while (pos < gap.length) {
    if (gap.startsWith('//', pos)) {
      const lineEnd = gap.slice(pos).search(/[\n\r\u2028\u2029]/);
      const end = lineEnd === -1 ? gap.length : pos + lineEnd;
      lines ??= [];
      lines.push(gap.slice(pos + 2, end).replace(/^ /, ''));
      pos = end;
    } else if (gap.startsWith('/*', pos)) {
      close();
      const end = gap.indexOf('*/', pos + 2);
      runs.push({ lines: false, text: '' });
      pos = end === -1 ? gap.length : end + 2;
    } else {
      // Brackets and commas end a run; space between `//` lines does not.
      if (!/\s/.test(gap.charAt(pos))) close();
      pos += 1;
    }
  }
  close();
  return runs;
}

/** A backslash before a line break continues a string: its lines must not move. */
const LINE_CONTINUATION = /\\(?:\r\n|[\n\r\u2028\u2029])/;

/** Indents every line after the first, unless that would change a string. */
function indent(text: string, by: string): string {
  if (LINE_CONTINUATION.test(text)) return text;
  return text.replace(/\n(?=[^\n])/g, `\n${by}`);
}

const indentOf = (line: string): number => /^[ \t]*/.exec(line)?.[0].length ?? 0;

/** Removes the indent all lines after the first share, unless that would change a string. */
function dedent(text: string): string {
  if (LINE_CONTINUATION.test(text)) return text;
  const lines = text.split('\n');
  const rest = lines.slice(1).filter((line) => line.trim() !== '');
  if (rest.length === 0) return text;
  const common = Math.min(...rest.map(indentOf));
  if (common === 0) return text;
  return [
    lines[0],
    ...lines.slice(1).map((line) => line.slice(Math.min(common, indentOf(line)))),
  ].join('\n');
}
