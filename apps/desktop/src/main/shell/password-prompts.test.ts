// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest';
import { PasswordPrompts, type PromptWindow } from './password-prompts';

class FakeWindow implements PromptWindow {
  closed: (() => void) | undefined;
  destroyed = false;

  once(_event: 'closed', listener: () => void): this {
    this.closed = listener;
    return this;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    this.destroyed = true;
    this.closed?.();
  }
}

function setUp() {
  const windows: FakeWindow[] = [];
  const titles: string[] = [];
  const prompts = new PasswordPrompts((title) => {
    titles.push(title);
    const window = new FakeWindow();
    windows.push(window);
    return window;
  });
  const window = (index = windows.length - 1): FakeWindow => {
    const found = windows[index];
    if (!found) throw new Error('No window was opened.');
    return found;
  };
  return { prompts, windows, titles, window };
}

const open = () => new AbortController().signal;

describe('PasswordPrompts', () => {
  it('gives the answer to the prompt and closes its window', async () => {
    const { prompts, titles, window } = setUp();
    const asked = prompts.ask('Password: dev', open());
    expect(titles).toEqual(['Password: dev']);
    expect(prompts.answer('hunter2')).toEqual({ accepted: true });
    await expect(asked).resolves.toBe('hunter2');
    expect(window().destroyed).toBe(true);
  });

  it('gives nothing when the window closes', async () => {
    const { prompts, window } = setUp();
    const asked = prompts.ask('t', open());
    window().closed?.();
    await expect(asked).resolves.toBeUndefined();
  });

  it('closes the window and gives nothing when the input ends', async () => {
    const { prompts, window } = setUp();
    const controller = new AbortController();
    const asked = prompts.ask('t', controller.signal);
    controller.abort();
    await expect(asked).resolves.toBeUndefined();
    expect(window().destroyed).toBe(true);
    expect(prompts.answer('too late')).toEqual({ accepted: false });
  });

  it('opens nothing for an input already over', async () => {
    const { prompts, windows } = setUp();
    await expect(prompts.ask('t', AbortSignal.abort())).resolves.toBeUndefined();
    expect(windows).toEqual([]);
  });

  it('refuses a second prompt while one is open, and takes one after', async () => {
    const { prompts, windows } = setUp();
    const first = prompts.ask('t', open());
    expect(() => prompts.ask('t', open())).toThrow('Another password prompt is open');
    expect(windows).toHaveLength(1);
    prompts.answer('one');
    await first;
    const second = prompts.ask('t', open());
    prompts.answer('two');
    await expect(second).resolves.toBe('two');
  });

  it('accepts an answer once, with nothing waiting afterwards', async () => {
    const { prompts } = setUp();
    const listener = vi.fn();
    void prompts.ask('t', open()).then(listener);
    expect(prompts.answer('one')).toEqual({ accepted: true });
    expect(prompts.answer('two')).toEqual({ accepted: false });
    await vi.waitFor(() => expect(listener).toHaveBeenCalledExactlyOnceWith('one'));
  });
});
