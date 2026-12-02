// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { updateSupport, type BuildFacts } from './update-support';

const release: BuildFacts = {
  packaged: true,
  release: true,
  hasUpdateKey: true,
  windowsStore: false,
  platform: 'darwin',
  appImage: false,
};

describe('updateSupport', () => {
  it('updates a packaged release build with the update key', () => {
    expect(updateSupport(release)).toEqual({ supported: true, canInstall: true });
  });

  it('never updates a build run from source', () => {
    expect(updateSupport({ ...release, packaged: false })).toEqual({
      supported: false,
      reason: 'development',
    });
  });

  it('leaves Microsoft Store installs to the Store', () => {
    expect(updateSupport({ ...release, platform: 'win32', windowsStore: true })).toEqual({
      supported: false,
      reason: 'store',
    });
  });

  it('does not update builds made outside the release workflow, or without the key', () => {
    expect(updateSupport({ ...release, release: false })).toMatchObject({
      reason: 'not-a-release',
    });
    expect(updateSupport({ ...release, hasUpdateKey: false })).toMatchObject({
      reason: 'not-a-release',
    });
  });

  it('replaces itself on Linux only as an AppImage', () => {
    expect(updateSupport({ ...release, platform: 'linux' })).toEqual({
      supported: true,
      canInstall: false,
    });
    expect(updateSupport({ ...release, platform: 'linux', appImage: true })).toEqual({
      supported: true,
      canInstall: true,
    });
  });
});
