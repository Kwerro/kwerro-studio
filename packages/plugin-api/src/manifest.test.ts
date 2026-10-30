// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { PluginManifestSchema, isApiVersionCompatible, parsePluginManifest } from './manifest';

const valid = {
  id: 'example.hello',
  name: 'Hello',
  version: '1.0.0',
  license: 'MIT',
  apiVersion: '0.1.0',
  main: 'dist/index.js',
  contributes: { commands: [{ id: 'hello.say', title: 'Say hello' }] },
};

describe('PluginManifestSchema', () => {
  it('accepts a valid manifest', () => {
    expect(parsePluginManifest(valid).id).toBe('example.hello');
  });

  it('defaults contributes to an empty object', () => {
    const { contributes: _ignored, ...rest } = valid;
    expect(parsePluginManifest(rest).contributes).toEqual({});
  });

  it.each([
    ['an invalid id', { ...valid, id: 'Bad ID' }],
    ['a non-semver version', { ...valid, version: 'v1' }],
    ['an unknown contribution point', { ...valid, contributes: { telemetry: [] } }],
    ['unknown top-level keys', { ...valid, licenseKey: 'abc' }],
  ])('rejects %s', (_label, manifest) => {
    expect(PluginManifestSchema.safeParse(manifest).success).toBe(false);
  });
});

describe('isApiVersionCompatible', () => {
  it('pins pre-1.0 versions to the same minor', () => {
    expect(isApiVersionCompatible('0.1.0', '0.1.3')).toBe(true);
    expect(isApiVersionCompatible('0.1.4', '0.1.3')).toBe(false);
    expect(isApiVersionCompatible('0.1.0', '0.2.0')).toBe(false);
  });

  it('uses caret semantics from 1.0', () => {
    expect(isApiVersionCompatible('1.2.0', '1.4.1')).toBe(true);
    expect(isApiVersionCompatible('1.5.0', '1.4.1')).toBe(false);
    expect(isApiVersionCompatible('1.0.0', '2.0.0')).toBe(false);
  });
});
