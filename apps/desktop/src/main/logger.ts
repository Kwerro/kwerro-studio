// SPDX-License-Identifier: GPL-3.0-or-later

import { redact } from '@burrowly/core';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const levelOrder: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(event: string, meta?: Record<string, unknown>): void;
  info(event: string, meta?: Record<string, unknown>): void;
  warn(event: string, meta?: Record<string, unknown>): void;
  error(event: string, meta?: Record<string, unknown>): void;
}

export type LogSink = (line: string) => void;

function parseLevel(value: string | undefined): LogLevel {
  return value === 'debug' || value === 'info' || value === 'warn' || value === 'error'
    ? value
    : 'info';
}

/**
 * Structured JSON-lines logger for the main process. All metadata is passed
 * through `redact` so credentials never reach the output. Level is set with
 * the `BURROWLY_LOG_LEVEL` environment variable (default `info`).
 */
export function createLogger(
  level: LogLevel = parseLevel(process.env['BURROWLY_LOG_LEVEL']),
  sink: LogSink = (line) => process.stderr.write(`${line}\n`),
): Logger {
  const log = (lvl: LogLevel, event: string, meta?: Record<string, unknown>) => {
    if (levelOrder[lvl] < levelOrder[level]) return;
    sink(
      JSON.stringify({
        time: new Date().toISOString(),
        level: lvl,
        event,
        ...(meta ? { meta: redact(meta) } : {}),
      }),
    );
  };
  return {
    debug: (event, meta) => log('debug', event, meta),
    info: (event, meta) => log('info', event, meta),
    warn: (event, meta) => log('warn', event, meta),
    error: (event, meta) => log('error', event, meta),
  };
}
