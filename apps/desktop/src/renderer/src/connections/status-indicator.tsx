// SPDX-License-Identifier: GPL-3.0-or-later

import type { ConnectionStatus } from '@burrowly/shared';
import { cn } from '@burrowly/ui';
import { t } from '../i18n';
import { statusMessages } from './connection-text';

const dots: Record<ConnectionStatus, string> = {
  disconnected: 'bg-muted/40',
  connecting: 'bg-warning animate-pulse',
  reconnecting: 'bg-warning animate-pulse',
  connected: 'bg-success',
  error: 'bg-danger',
};

export function StatusDot({ status, className }: { status: ConnectionStatus; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('inline-block size-2 shrink-0 rounded-full', dots[status], className)}
    />
  );
}

export function StatusLabel({ status }: { status: ConnectionStatus }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm" data-testid="connection-status">
      <StatusDot status={status} />
      {t(statusMessages[status])}
    </span>
  );
}
