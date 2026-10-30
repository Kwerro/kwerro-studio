// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { filePurposes } from '@burrowly/shared';
import { openFileDialogOptions } from './open-file';

describe('openFileDialogOptions', () => {
  it.each(filePurposes)('opens a single file for %s', (purpose) => {
    const options = openFileDialogOptions(purpose, '/home/alice');
    expect(options.properties).toEqual(['openFile', 'showHiddenFiles']);
    expect(options.title).toBeTruthy();
  });

  it('starts SSH keys in ~/.ssh', () => {
    expect(openFileDialogOptions('sshPrivateKey', '/home/alice').defaultPath).toBe(
      '/home/alice/.ssh',
    );
  });
});
