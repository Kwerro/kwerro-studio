// SPDX-License-Identifier: GPL-3.0-or-later

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FileOutput } from './file-output';

describe('a file output', () => {
  it('fails a write that is waiting on the compressor when the file cannot open', async () => {
    const out = new FileOutput('/no/such/folder/file', { gzip: true });
    // Too much to pass at once, so the write waits, and only the failure can end the wait.
    await expect(out.write(randomBytes(8 * 1024 * 1024))).rejects.toMatchObject({ code: 'ENOENT' });
    await out.destroy();
  });
});
