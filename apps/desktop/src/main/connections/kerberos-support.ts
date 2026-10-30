// SPDX-License-Identifier: GPL-3.0-or-later

import { createRequire } from 'node:module';
import type { AuthSupport, KerberosUnavailableReason } from '@burrowly/shared';

/** Loads the native `kerberos` module; tests pass one that fails. */
export type KerberosLoader = () => unknown;

// Resolves from the built main bundle, as the driver's own `require('kerberos')` does.
const nodeRequire = createRequire(import.meta.url);
const loadKerberosModule: KerberosLoader = () => nodeRequire('kerberos');

export type KerberosSupport = AuthSupport['kerberos'];

/**
 * Checks whether GSSAPI can work here. `kerberos` is an optional native
 * module: a build or platform without it must still run, and only a
 * connection that chooses GSSAPI reports the problem. Loading it has no
 * side effects beyond loading the system GSSAPI library.
 */
export function checkKerberos(
  load: KerberosLoader = loadKerberosModule,
  platform: NodeJS.Platform = process.platform,
): { support: KerberosSupport; error?: unknown } {
  // Only the Windows (SSPI) build reads a user and password; elsewhere a ticket is needed.
  const passwordSignIn = platform === 'win32';
  try {
    load();
    return { support: { available: true, passwordSignIn } };
  } catch (error: unknown) {
    return {
      support: { available: false, reason: unavailableReason(error), passwordSignIn },
      error,
    };
  }
}

function unavailableReason(error: unknown): KerberosUnavailableReason {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (code === 'MODULE_NOT_FOUND') return 'notInstalled';
  // Linux: the module links against MIT Kerberos (libgssapi_krb5.so.2).
  if (typeof message === 'string' && /libgssapi|libkrb5|cannot open shared object/i.test(message)) {
    return 'systemLibraryMissing';
  }
  return 'loadFailed';
}
