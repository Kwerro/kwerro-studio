// SPDX-License-Identifier: GPL-3.0-or-later

import {
  SESSION_NAME_MAX_LENGTH,
  SessionNameSchema,
  sameSessionName,
  type SessionListResponse,
} from '@burrowly/shared';
import type { MessageKey } from '../i18n';

/** Why a name cannot be used, checked before main is asked; null when it can. */
export function nameProblem(
  name: string,
  id: string,
  sessions: SessionListResponse['sessions'],
): MessageKey | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'sessions.rename.empty';
  if (trimmed.length > SESSION_NAME_MAX_LENGTH) return 'sessions.rename.tooLong';
  if (!SessionNameSchema.safeParse(trimmed).success) return 'sessions.rename.invalid';
  if (sessions.some((other) => other.id !== id && sameSessionName(other.name, trimmed))) {
    return 'sessions.rename.taken';
  }
  return null;
}
