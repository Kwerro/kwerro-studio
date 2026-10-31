// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { checkKerberos } from './kerberos-support';

function failing(message: string, code?: string) {
  return () => {
    throw Object.assign(new Error(message), code ? { code } : {});
  };
}

describe('checkKerberos', () => {
  it('loads the real module on this machine', () => {
    expect(checkKerberos(undefined, 'darwin')).toEqual({
      support: { available: true, passwordSignIn: false },
    });
  });

  it('offers password sign-in on Windows only', () => {
    expect(checkKerberos(() => ({}), 'win32').support.passwordSignIn).toBe(true);
    expect(checkKerberos(() => ({}), 'linux').support.passwordSignIn).toBe(false);
  });

  it.each([
    ["Cannot find module 'kerberos'", 'MODULE_NOT_FOUND', 'notInstalled'],
    [
      'libgssapi_krb5.so.2: cannot open shared object file: No such file or directory',
      undefined,
      'systemLibraryMissing',
    ],
    ['dlopen: incompatible architecture', undefined, 'loadFailed'],
  ] as const)('reports %s as %s', (message, code, reason) => {
    const { support, error } = checkKerberos(failing(message, code), 'linux');
    expect(support).toEqual({ available: false, reason, passwordSignIn: false });
    expect(error).toBeInstanceOf(Error);
  });
});
