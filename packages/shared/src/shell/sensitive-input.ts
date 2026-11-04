// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * Which shell inputs may hold a password, so they are not kept in history.
 * Passwords reach the shell's user commands only through `passwordPrompt()`,
 * and main refuses any other `pwd`; but an input is kept as it starts, so one
 * typed with a password in it must be left out by its text alone.
 *
 * The check errs towards leaving out: `db.passwords.find()` is not kept, and
 * neither is `db.createUser({ pwd: p })`, whatever `p` is. It reads text only,
 * so it cannot see `["p" + "wd"]`; main takes such an input back out of
 * history when it refuses the password.
 */

/** Forms that name a password but cannot hold one. */
const SAFE_FORMS = [
  /(["']?)pwd\1\s*:\s*passwordPrompt\(\s*\)/gi,
  /changeUserPassword\([^,()]*,\s*passwordPrompt\(\s*\)/gi,
  /passwordPrompt\(\s*\)/gi,
];

const NAMES_A_PASSWORD = /pwd|passw/i;

/** Whether an input may hold a password, and so is not kept in history. */
export function mayHoldPassword(code: string): boolean {
  const rest = SAFE_FORMS.reduce((text, form) => text.replace(form, ''), code);
  return NAMES_A_PASSWORD.test(rest);
}
