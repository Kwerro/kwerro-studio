// SPDX-License-Identifier: GPL-3.0-or-later

import { Int32 } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { UserFacingError } from '../ipc/user-facing-error';
import { toWriteError } from './write-errors';

function serverError(code: unknown, errmsg: string) {
  return Object.assign(new Error(errmsg), { name: 'MongoServerError', code, errmsg });
}

describe('toWriteError', () => {
  it('explains a duplicate key and adds the server message for the user', () => {
    const error = toWriteError(
      serverError(11000, 'E11000 duplicate key error collection: shop.users index: email_1'),
    );
    expect(error.code).toBe('WRITE_REFUSED');
    expect(error.message).toMatch(/^Another document already has this value/);
    expect(error.message).toContain('The server said: E11000 duplicate key error');
  });

  it('points validation failures at the Validation tab', () => {
    const error = toWriteError(serverError(121, 'Document failed validation'));
    expect(error).toMatchObject({ code: 'WRITE_REFUSED' });
    expect(error.message).toContain('Validation tab');
  });

  it('reads codes decoded as BSON Int32', () => {
    expect(toWriteError(serverError(new Int32(166), 'Namespace is a view'))).toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringContaining('Views are read-only') as string,
    });
  });

  it('shortens long server messages', () => {
    const error = toWriteError(serverError(121, 'x'.repeat(1000)));
    expect(error.message.length).toBeLessThan(500);
    expect(error.message.endsWith('…')).toBe(true);
  });

  it('gives the explanation alone when the server sent no message', () => {
    expect(toWriteError(serverError(66, '')).message).toBe(
      'This field cannot be changed: it is the _id or part of the shard key.',
    );
  });

  it('maps everything else as a read would', () => {
    expect(toWriteError(serverError(13, 'not authorized'))).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(toWriteError(serverError(50, 'operation exceeded time limit'))).toMatchObject({
      code: 'TIMEOUT',
    });
    expect(toWriteError(serverError(8000, 'something else'))).toMatchObject({
      code: 'DATABASE_ERROR',
      message: 'The server could not complete the request.',
    });
  });

  it('passes user-facing errors through', () => {
    const error = new UserFacingError('CONFLICT', 'changed');
    expect(toWriteError(error)).toBe(error);
  });
});
