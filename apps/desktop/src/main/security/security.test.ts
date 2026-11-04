// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { buildContentSecurityPolicy } from './csp';
import {
  createIpcSenderCheck,
  createPasswordPromptCheck,
  createTrustedOriginCheck,
  isAllowedExternalUrl,
} from './trusted-origin';

describe('createTrustedOriginCheck', () => {
  const prod = createTrustedOriginCheck({
    devServerUrl: undefined,
    rendererFileUrl: 'file:///app/out/renderer/index.html',
  });
  const dev = createTrustedOriginCheck({
    devServerUrl: 'http://localhost:5173/',
    rendererFileUrl: 'file:///app/out/renderer/index.html',
  });

  it('trusts the packaged renderer file only', () => {
    expect(prod('file:///app/out/renderer/index.html')).toBe(true);
    expect(prod('file:///app/out/renderer/index.html#/route')).toBe(true);
    expect(prod('file:///etc/passwd')).toBe(false);
    expect(prod('http://localhost:5173/')).toBe(false);
  });

  it('trusts the dev server origin in development', () => {
    expect(dev('http://localhost:5173/some/path')).toBe(true);
    expect(dev('http://localhost:5174/')).toBe(false);
    expect(dev('https://example.com/')).toBe(false);
  });

  it('rejects missing and malformed URLs', () => {
    expect(prod(undefined)).toBe(false);
    expect(prod('not a url')).toBe(false);
  });
});

describe('the password prompt’s page', () => {
  const rendererFileUrl = 'file:///app/out/renderer/index.html';
  const promptFileUrl = 'file:///app/out/renderer/password-prompt.html';
  const prod = createPasswordPromptCheck({ devServerUrl: undefined, promptFileUrl });
  const dev = createPasswordPromptCheck({
    devServerUrl: 'http://localhost:5173/',
    promptFileUrl,
  });

  it('is that page alone', () => {
    expect(prod(promptFileUrl)).toBe(true);
    expect(prod(rendererFileUrl)).toBe(false);
    expect(prod('file:///other/password-prompt.html')).toBe(false);
    expect(prod('https://example.com/password-prompt.html')).toBe(false);
    expect(prod(undefined)).toBe(false);
    expect(prod('not a url')).toBe(false);
    expect(dev('http://localhost:5173/password-prompt.html')).toBe(true);
    expect(dev('http://localhost:5173/')).toBe(false);
    expect(dev('http://localhost:9999/password-prompt.html')).toBe(false);
  });

  const allowed = (dev: boolean) =>
    createIpcSenderCheck({
      isTrustedUrl: createTrustedOriginCheck({
        devServerUrl: dev ? 'http://localhost:5173/' : undefined,
        rendererFileUrl,
      }),
      isPasswordPromptUrl: createPasswordPromptCheck({
        devServerUrl: dev ? 'http://localhost:5173/' : undefined,
        promptFileUrl,
      }),
    });

  it('may send the answer and nothing else, and the main renderer may not send it', () => {
    expect(allowed(false)(promptFileUrl, 'shell-password:answer')).toBe(true);
    expect(allowed(false)(promptFileUrl, 'shell:evaluate')).toBe(false);
    expect(allowed(false)(rendererFileUrl, 'shell-password:answer')).toBe(false);
    expect(allowed(false)(rendererFileUrl, 'shell:evaluate')).toBe(true);
    expect(allowed(false)('https://example.com/', 'shell-password:answer')).toBe(false);
  });

  it('holds on the dev server too, which trusts its whole origin', () => {
    const prompt = 'http://localhost:5173/password-prompt.html';
    expect(allowed(true)(prompt, 'shell-password:answer')).toBe(true);
    expect(allowed(true)(prompt, 'shell:evaluate')).toBe(false);
    expect(allowed(true)('http://localhost:5173/', 'shell-password:answer')).toBe(false);
    expect(allowed(true)('http://localhost:5173/', 'shell:evaluate')).toBe(true);
  });
});

describe('isAllowedExternalUrl', () => {
  it.each([
    ['https://github.com/', true],
    ['mailto:someone@example.com', true],
    ['http://insecure.example', false],
    ['file:///etc/passwd', false],
    ['javascript:alert(1)', false],
    ['smb://host/share', false],
  ])('%s → %s', (url, allowed) => {
    expect(isAllowedExternalUrl(url)).toBe(allowed);
  });
});

describe('buildContentSecurityPolicy', () => {
  it('locks scripts to self in production', () => {
    const csp = buildContentSecurityPolicy({ dev: false });
    expect(csp).toContain("script-src 'self';");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).toContain("object-src 'none'");
  });

  it('never allows eval, even in development', () => {
    expect(buildContentSecurityPolicy({ dev: true })).not.toContain('unsafe-eval');
  });
});
