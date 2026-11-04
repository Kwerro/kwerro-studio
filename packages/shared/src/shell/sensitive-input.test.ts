// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { mayHoldPassword } from './sensitive-input';

describe('mayHoldPassword', () => {
  it.each([
    'db.createUser({ user: "ann", pwd: "x", roles: [] })',
    'db.createUser({ user: "ann", "pwd": "x", roles: [] })',
    "db.runCommand({ createUser: 'ann', 'PWD': 'x' })",
    'db.updateUser("ann", { pwd: "x" })',
    'db.changeUserPassword("ann", "x")',
    'const password = "x"',
    'let passwd = "x"',
    'const p = "x"; db.createUser({ user: "ann", pwd: p, roles: [] })',
    'const p = passwordPrompt(); db.createUser({ user: "ann", pwd: p, roles: [] })',
    'db.createUser({ pwd: passwordPrompt("x") })',
    'db.createUser({ pwd: passwordPrompt(), other: { pwd: "x" } })',
    'db.changeUserPassword("ann", passwordPrompt()); db.changeUserPassword("bob", "x")',
    'db.passwords.find()',
  ])('leaves out %s', (code) => {
    expect(mayHoldPassword(code)).toBe(true);
  });

  it.each([
    'db.createUser({ user: "ann", pwd: passwordPrompt(), roles: [] })',
    'db.createUser({ user: "ann", "pwd" : passwordPrompt( ), roles: [] })',
    'db.updateUser("ann", { pwd: passwordPrompt() })',
    'db.changeUserPassword("ann", passwordPrompt())',
    'db.changeUserPassword(name, passwordPrompt())',
    'const p = passwordPrompt()',
    'db.dropUser("ann")',
    'db.t.find({ a: 1 })',
    'show users',
  ])('keeps %s', (code) => {
    expect(mayHoldPassword(code)).toBe(false);
  });
});
