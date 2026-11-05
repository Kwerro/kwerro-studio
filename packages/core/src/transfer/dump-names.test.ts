// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  checkDumpDirectoryNames,
  decodeDumpName,
  dumpCollectionName,
  dumpFileNames,
  encodeDumpName,
  readDumpFileName,
} from './dump-names';

describe('encodeDumpName', () => {
  it('escapes names as mongodump does', () => {
    const names: [string, string][] = [
      ['plain', 'plain'],
      ['x.y', 'x.y'],
      ['a-b_c~d', 'a-b_c~d'],
      ['sp ace', 'sp+ace'],
      ['pl+us', 'pl%2Bus'],
      ['sl/ash', 'sl%2Fash'],
      ['back\\slash', 'back%5Cslash'],
      ['per%cent', 'per%25cent'],
      ['é', '%C3%A9'],
      ['😀', '%F0%9F%98%80'],
      ['a:b*c?d"e<f>g|h', 'a%3Ab%2Ac%3Fd%22e%3Cf%3Eg%7Ch'],
    ];
    for (const [name, escaped] of names) expect(encodeDumpName(name)).toBe(escaped);
  });

  it('never gives a name that is a path', () => {
    for (const name of ['..', '.', '...', '../..', '..\\x', '/etc/passwd', 'a/../b']) {
      const escaped = encodeDumpName(name);
      expect(escaped).not.toMatch(/[/\\]/);
      expect(escaped).not.toMatch(/^\.+$/);
      expect(decodeDumpName(escaped)).toBe(name);
    }
  });

  it('keeps Windows device names openable, and still the same name', () => {
    for (const name of ['con', 'CON', 'prn', 'aux', 'nul', 'com1', 'LPT9']) {
      const escaped = encodeDumpName(name);
      expect(escaped).not.toBe(name);
      expect(decodeDumpName(escaped)).toBe(name);
    }
    expect(encodeDumpName('console')).toBe('console');
  });

  it('round-trips every kind of name', () => {
    for (const name of ['a b+c%d/é😀', '%20', '+', ' ', '%', 'x%2Fy']) {
      expect(decodeDumpName(encodeDumpName(name))).toBe(name);
    }
  });
});

describe('decodeDumpName', () => {
  it('reads any valid escape, in either case', () => {
    expect(decodeDumpName('%63on')).toBe('con');
    expect(decodeDumpName('%c3%a9')).toBe('é');
    expect(decodeDumpName('a+b')).toBe('a b');
  });

  it('keeps a character the file system gave unescaped', () => {
    expect(decodeDumpName('é')).toBe('é');
  });

  it('refuses bad escapes and bad UTF-8', () => {
    for (const text of ['%', '%2', '%zz', 'a%', '%FF', '%C3', '%ED%A0%80']) {
      expect(decodeDumpName(text)).toBeUndefined();
    }
  });
});

describe('dump file names', () => {
  it('names the files of a collection', () => {
    expect(dumpFileNames('sp ace', false)).toEqual({
      data: 'sp+ace.bson',
      metadata: 'sp+ace.metadata.json',
    });
    expect(dumpFileNames('c', true)).toEqual({
      data: 'c.bson.gz',
      metadata: 'c.metadata.json.gz',
    });
  });

  it('reads what a file holds', () => {
    expect(readDumpFileName('a.bson')).toEqual({ kind: 'data', gzip: false, stem: 'a' });
    expect(readDumpFileName('a.bson.gz')).toEqual({ kind: 'data', gzip: true, stem: 'a' });
    expect(readDumpFileName('a.metadata.json')).toEqual({
      kind: 'metadata',
      gzip: false,
      stem: 'a',
    });
    expect(readDumpFileName('a.metadata.json.gz')).toEqual({
      kind: 'metadata',
      gzip: true,
      stem: 'a',
    });
  });

  it('keeps a collection whose own name looks like an ending', () => {
    expect(readDumpFileName('x.metadata.json.bson')).toMatchObject({
      kind: 'data',
      stem: 'x.metadata.json',
    });
  });

  it('ignores other files', () => {
    for (const name of ['prelude.json', 'prelude.json.gz', 'notes.txt', '.bson', '.gz', '']) {
      expect(readDumpFileName(name)).toBeUndefined();
    }
  });
});

describe('dumpCollectionName', () => {
  const hash = '02mW-EhxMxXsZ8vh0-6fogZ0Bd4';

  it('decodes an ordinary name, and ignores the metadata', () => {
    expect(dumpCollectionName('sp+ace')).toBe('sp ace');
    expect(dumpCollectionName('real', 'admin.system.users')).toBe('real');
    expect(dumpCollectionName('%zz')).toBeUndefined();
  });

  it('takes a cut name from the metadata', () => {
    expect(dumpCollectionName(`long%C3%A9%24${hash}`, 'longé and the rest')).toBe(
      'longé and the rest',
    );
  });

  it('believes the metadata only if it begins as the file name does', () => {
    expect(dumpCollectionName(`long%24${hash}`, 'other')).toBe(`long$${hash}`);
    expect(dumpCollectionName(`long%24${hash}`)).toBe(`long$${hash}`);
  });

  it('does not treat a short hash or a stray dollar as cut', () => {
    expect(dumpCollectionName('a%24b', 'a and more')).toBe('a$b');
  });
});

describe('checkDumpDirectoryNames', () => {
  it('accepts names that can share a directory', () => {
    expect(checkDumpDirectoryNames(['a', 'b', 'é', 'É', 'a b'])).toEqual([]);
  });

  it('finds names that differ only by case', () => {
    expect(checkDumpDirectoryNames(['Case', 'other', 'case'])).toEqual([
      { index: 2, code: 'caseClash' },
    ]);
  });

  it('finds names too long for a file once escaped', () => {
    expect(checkDumpDirectoryNames(['x'.repeat(238)])).toEqual([]);
    expect(checkDumpDirectoryNames(['x'.repeat(239)])).toEqual([{ index: 0, code: 'nameTooLong' }]);
    expect(checkDumpDirectoryNames(['é'.repeat(50)])).toEqual([{ index: 0, code: 'nameTooLong' }]);
  });
});
