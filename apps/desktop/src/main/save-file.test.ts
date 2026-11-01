// SPDX-License-Identifier: GPL-3.0-or-later

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { codeDialogOptions, exportDialogOptions, exportFileName } from './save-file';

describe('exportFileName', () => {
  it('names the file after the collection, with the format’s extension', () => {
    expect(exportFileName('users', 'json')).toBe('users.json');
    expect(exportFileName('users', 'csv')).toBe('users.csv');
  });

  it('replaces characters no file system allows, and leading dots', () => {
    expect(exportFileName('a/b\\c:d*e?f"g<h>i|j\u0001', 'json')).toBe('a_b_c_d_e_f_g_h_i_j_.json');
    expect(exportFileName('..hidden', 'csv')).toBe('_hidden.csv');
  });
});

describe('exportDialogOptions', () => {
  it('starts in the given folder, filtered to the format', () => {
    expect(exportDialogOptions('users', 'csv', '/home/me/Downloads')).toMatchObject({
      defaultPath: join('/home/me/Downloads', 'users.csv'),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
  });
});

describe('codeDialogOptions', () => {
  it('names the file as the language expects, Java after its class', () => {
    expect(codeDialogOptions('java', '/home/me/Downloads')).toMatchObject({
      defaultPath: join('/home/me/Downloads', 'Pipeline.java'),
      filters: [{ name: 'Java', extensions: ['java'] }],
    });
    expect(codeDialogOptions('node', '/d')).toMatchObject({
      defaultPath: join('/d', 'pipeline.mjs'),
      filters: [{ name: 'JavaScript', extensions: ['mjs'] }],
    });
  });
});
