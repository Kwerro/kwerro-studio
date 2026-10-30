// SPDX-License-Identifier: GPL-3.0-or-later

import { ipcEvents, type IpcEventChannel, type IpcEventPayload } from '@burrowly/shared';
import type { Logger } from '../logger';

export interface EventTarget {
  send(channel: string, payload: unknown): void;
  isDestroyed(): boolean;
}

export type SendEvent = <C extends IpcEventChannel>(
  channel: C,
  payload: IpcEventPayload<C>,
) => void;

/**
 * Pushes contract events to every renderer. Payloads are validated against
 * the contract before sending, the same way invoke responses are.
 */
export function createEventSender(
  getTargets: () => EventTarget[],
  { logger }: { logger: Logger },
): SendEvent {
  return (channel, payload) => {
    const parsed = ipcEvents[channel].safeParse(payload);
    if (!parsed.success) {
      logger.error('ipc.invalid_event', { channel });
      return;
    }
    for (const target of getTargets()) {
      if (!target.isDestroyed()) target.send(channel, parsed.data);
    }
  };
}
