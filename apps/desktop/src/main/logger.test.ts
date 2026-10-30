// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { createLogger } from './logger';

describe('createLogger', () => {
  it('writes structured lines and redacts secrets', () => {
    const lines: string[] = [];
    const logger = createLogger('info', (line) => lines.push(line));
    logger.info('connection.failed', { uri: 'mongodb://u:p@h', host: 'h', password: 'pw' });

    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry).toMatchObject({
      level: 'info',
      event: 'connection.failed',
      meta: { uri: '[REDACTED]', host: 'h', password: '[REDACTED]' },
    });
    expect(lines[0]).not.toContain('u:p@');
  });

  it('drops entries below the configured level', () => {
    const lines: string[] = [];
    const logger = createLogger('warn', (line) => lines.push(line));
    logger.info('ignored');
    logger.warn('kept');
    expect(lines).toHaveLength(1);
  });
});
