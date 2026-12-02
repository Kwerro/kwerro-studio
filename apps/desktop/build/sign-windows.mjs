// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * electron-builder's Windows signing hook (win.signtoolOptions.sign), called
 * for each file it signs. Kwerro's certificate is not chosen yet (SignPath
 * Foundation or Certum, see the brief's Milestone 10 notes), so the command
 * comes from the release environment:
 *
 *   WINDOWS_SIGN_COMMAND  a command with {file} where the file goes, e.g.
 *     signtool sign /fd sha256 /tr http://time.certum.pl /td sha256 /sha1 <thumbprint> {file}
 *
 * Without it the file stays unsigned (dry runs, forks). The command can hold
 * secrets, so it is never printed, and its output is not shown either.
 */

import { execSync } from 'node:child_process';
import { basename } from 'node:path';

/** @param {{ path: string }} configuration */
export async function sign(configuration) {
  const template = process.env['WINDOWS_SIGN_COMMAND'];
  const name = basename(configuration.path);
  // The Store package is signed by the Microsoft Store with its own identity; our certificate's
  // publisher would not match the package's, which Windows refuses. Its contents are signed.
  if (/\.(appx|msix)$/i.test(name)) {
    console.log(`Left for the Microsoft Store to sign: ${name}`);
    return;
  }
  if (!template) {
    console.log(`Not signed (no WINDOWS_SIGN_COMMAND): ${name}`);
    return;
  }
  const quoted = `"${configuration.path.replace(/"/g, '')}"`;
  try {
    execSync(template.split('{file}').join(quoted), { stdio: 'ignore', windowsHide: true });
  } catch {
    throw new Error(`Signing failed for ${name}.`);
  }
  console.log(`Signed ${name}`);
  await Promise.resolve();
}

export default sign;
