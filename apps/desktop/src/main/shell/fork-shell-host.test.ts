// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from 'vitest';

const fork = vi.hoisted(() => vi.fn(() => ({ postMessage: vi.fn(), on: vi.fn(), kill: vi.fn() })));
vi.mock('electron', () => ({ utilityProcess: { fork } }));

const { forkShellHost } = await import('./fork-shell-host');

describe('forkShellHost', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives the host none of main's environment, and no output streams", () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://ann:hunter2-env-marker@db.example');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'aws-env-marker');
    forkShellHost();
    const [, , options] = fork.mock.calls.at(-1) as unknown as [
      string,
      string[],
      { env: Record<string, string>; stdio: string },
    ];
    expect(options.stdio).toBe('ignore');
    // Electron reads an empty env as none given, and passes everything on.
    expect(options.env).toEqual({ BURROWLY_SHELL_HOST: '1' });
    expect(JSON.stringify(options)).not.toMatch(/env-marker/);
  });
});
