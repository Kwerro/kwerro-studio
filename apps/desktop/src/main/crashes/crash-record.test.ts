// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { crashError, crashProcessOf, crashReason, isCrash } from './crash-record';

describe('crash records', () => {
  it("names Burrowly's hosts from their service names", () => {
    expect(crashProcessOf({ type: 'Utility', name: 'Burrowly Shell' })).toBe('shell-host');
    expect(crashProcessOf({ type: 'Utility', name: 'Burrowly Data' })).toBe('data-host');
    expect(crashProcessOf({ type: 'Utility', name: 'Network Service' })).toBe('utility');
    expect(crashProcessOf({ type: 'GPU' })).toBe('gpu');
    expect(crashProcessOf({ type: 'Zygote' })).toBe('other');
  });

  it('counts crashes, not processes ended on purpose', () => {
    for (const reason of ['crashed', 'oom', 'abnormal-exit', 'launch-failed']) {
      expect(isCrash(reason)).toBe(true);
    }
    expect(isCrash('killed')).toBe(false);
    expect(isCrash('clean-exit')).toBe(false);
  });

  it("keeps Electron's reason only in its own words", () => {
    expect(crashReason('oom')).toBe('oom');
    expect(crashReason('Something <odd>')).toBe('other');
  });

  it("keeps an error's name, code and frames, never its message or paths", () => {
    const error = Object.assign(new TypeError('cannot read "s3cr3t" of {"card":"4111"}'), {
      code: 'ERR_SOMETHING',
    });
    error.stack = [
      'TypeError: cannot read "s3cr3t" of {"card":"4111"}',
      '    at readValue (/Users/someone/Apps/Burrowly.app/Contents/Resources/app.asar/out/main/index.js:120:7)',
      '    at C:\\Users\\someone\\AppData\\Local\\Programs\\burrowly\\resources\\app.asar\\out\\main\\index.js:9:3',
      '    at async Promise.all (index 0)',
    ].join('\n');
    const kept = crashError(error);
    expect(kept).toEqual({
      name: 'TypeError',
      code: 'ERR_SOMETHING',
      frames: ['readValue (index.js:120:7)', 'index.js:9:3'],
    });
    expect(JSON.stringify(kept)).not.toMatch(/s3cr3t|4111|someone|Users/);
  });

  it('drops a code that is not a code, and handles what is not an Error', () => {
    expect(crashError(Object.assign(new Error('x'), { code: 'value: 42' }))).not.toHaveProperty(
      'code',
    );
    expect(crashError('a thrown string')).toEqual({ name: 'Error', frames: [] });
  });
});
