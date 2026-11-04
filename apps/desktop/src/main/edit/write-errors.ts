// SPDX-License-Identifier: GPL-3.0-or-later

import { numericCode, serverMessage, toBrowseError } from '../browse/browse-errors';
import { UserFacingError } from '../ipc/user-facing-error';

/**
 * Why the server refused a write, by its error code (see the server's
 * error_codes.yml). Each explanation says what the user can do about it.
 */
const REFUSALS = new Map<number, string>([
  [11000, 'Another document already has this value in a field that must be unique.'],
  [121, "The collection's validation rules refused this document. Check the Validation tab."],
  [166, 'Views are read-only. Edit the documents in the collection the view reads from.'],
  [
    10003,
    'Documents in a capped collection cannot change size. Keep the new values the same size.',
  ],
  [10334, 'The document would be larger than the 16 MB the server allows.'],
  [20, 'The server does not allow this operation on this collection.'],
  [72, 'The server does not allow this change on this collection (for example a time-series one).'],
  [66, 'This field cannot be changed: it is the _id or part of the shard key.'],
  [61, 'The change must name the full shard key of this sharded collection.'],
  [31025, 'The shard key can only change when the full shard key is matched.'],
  // Refusals of what the user wrote: operators, field names, types.
  [2, 'The server refused this change.'],
  [9, 'The server refused this change.'],
  [14, 'The server refused this change.'],
  [40, 'The change updates the same field twice.'],
  [52, 'Field names cannot start with $ here.'],
  [56, 'Field names cannot be empty here.'],
  [
    168,
    'The server does not know an operator used here. Editing in place needs MongoDB 5.0 or later.',
  ],
]);

/**
 * Maps a driver error from a user or role command. The server's refusal says
 * what it refused and quotes names, so it is shown, like a refused query. One
 * that quotes the password is not: the raw text is checked, as the shown text
 * is shortened and could cut the password in two.
 */
export function toUserCommandError(error: unknown, password?: string): UserFacingError {
  const { message, errmsg } = (error ?? {}) as { message?: unknown; errmsg?: unknown };
  const quoted = (text: unknown) => typeof text === 'string' && text.includes(password ?? '');
  if (password !== undefined && (quoted(message) || quoted(errmsg))) {
    return new UserFacingError(
      'WRITE_REFUSED',
      'The server refused this. Its message is not shown.',
    );
  }
  const mapped = toBrowseError(error);
  const detail = numericCode(error) === undefined ? undefined : serverMessage(error);
  return mapped.code === 'DATABASE_ERROR' && detail
    ? new UserFacingError('WRITE_REFUSED', `The server refused this: ${detail}`)
    : mapped;
}

/**
 * Maps a driver error from a write to a user-facing error. The server's own
 * message is added to refusals, shortened: it says which rule or key was
 * hit, and may quote the user's values. It goes to the user only; the logs
 * keep just the numeric code. Everything else maps as a read would.
 */
export function toWriteError(error: unknown): UserFacingError {
  if (error instanceof UserFacingError) return error;
  const code = numericCode(error);
  const explanation = code === undefined ? undefined : REFUSALS.get(code);
  if (explanation === undefined) return toBrowseError(error);
  const detail = serverMessage(error);
  return new UserFacingError(
    'WRITE_REFUSED',
    detail ? `${explanation} The server said: ${detail}` : explanation,
  );
}
