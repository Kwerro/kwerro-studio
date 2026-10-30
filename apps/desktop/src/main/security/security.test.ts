// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { buildContentSecurityPolicy } from './csp';
import { createTrustedOriginCheck, isAllowedExternalUrl } from './trusted-origin';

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
