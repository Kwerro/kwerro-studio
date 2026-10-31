// SPDX-License-Identifier: GPL-3.0-or-later

import { Int32 } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { queryRejection } from '../browse/browse-errors';
import { UserFacingError } from '../ipc/user-facing-error';
import { queryDocument } from './query-documents';

function refusal(text: string, part: 'filter' | 'projection' = 'filter'): UserFacingError {
  try {
    queryDocument(text, part);
  } catch (error: unknown) {
    if (error instanceof UserFacingError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('queryDocument', () => {
  it('builds the driver document', () => {
    expect(queryDocument('{ a: 1 }', 'filter')).toEqual({ a: new Int32(1) });
  });

  it('treats text without fields as no document', () => {
    expect(queryDocument('', 'filter')).toBeUndefined();
    expect(queryDocument(' {} // nothing', 'projection')).toBeUndefined();
  });

  it('points at the error by line and column, never quoting the text', () => {
    const error = refusal('{\n  email: "ada@example.com",\n  age: secret }', 'filter');
    expect(error.code).toBe('INVALID_QUERY');
    expect(error.message).toBe('The filter is not valid (line 3, column 8).');
    expect(error.message).not.toContain('secret');
    expect(refusal('{ a: 1 +', 'projection').message).toBe(
      'The projection is not valid (line 1, column 8).',
    );
  });

  it('refuses values the driver cannot send', () => {
    const error = refusal('{ a: NumberDecimal("1E+6145") }');
    expect(error).toMatchObject({ code: 'INVALID_QUERY' });
    expect(error.message).toContain('decimal128');
  });
});

describe('queryRejection', () => {
  it.each([
    [{ code: 2, codeName: 'BadValue' }],
    [{ code: 9, codeName: 'FailedToParse' }],
    [{ code: 139, codeName: 'JSInterpreterFailure' }],
    [{ code: 168, codeName: 'InvalidPipelineOperator' }],
    [{ code: 31254, codeName: 'Location31254' }],
  ])('reports %o as a refused query, with the server’s explanation', (error) => {
    const refused = queryRejection(Object.assign(new Error('unknown   operator:\n $gtt'), error));
    expect(refused).toMatchObject({
      code: 'INVALID_QUERY',
      message: 'The server refused this query: unknown operator: $gtt',
    });
  });

  it('shortens long explanations and copes with none', () => {
    const long = queryRejection(Object.assign(new Error('x'.repeat(1_000)), { code: 2 }));
    expect(long?.message).toHaveLength('The server refused this query: '.length + 300);
    expect(long?.message.endsWith('…')).toBe(true);
    expect(queryRejection(Object.assign(new Error(''), { code: 2 }))?.message).toBe(
      'The server refused this query. Check its operators, values and projection.',
    );
  });

  it.each([
    [{ code: 13, codeName: 'Unauthorized' }],
    [{ code: 50, codeName: 'MaxTimeMSExpired' }],
    [{ name: 'AbortError' }],
    [undefined],
  ])('leaves %o to the other error mappings', (error) => {
    expect(queryRejection(error)).toBeUndefined();
  });
});
