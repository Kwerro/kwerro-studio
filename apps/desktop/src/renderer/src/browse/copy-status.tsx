// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from 'react';
import { useCopyNotice } from './copy-menu';

/** How long "Copied" stays on screen. */
const SHOWN_MS = 2000;

/** Says that a Copy item worked (or why not), briefly, and to screen readers. */
export function CopyStatus() {
  const { message, at } = useCopyNotice();
  useEffect(() => {
    if (message === null) return;
    const timer = setTimeout(() => {
      if (useCopyNotice.getState().at === at) useCopyNotice.setState({ message: null });
    }, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [message, at]);
  return (
    <div role="status" className="pointer-events-none fixed right-4 bottom-4 z-50">
      {message && (
        <p className="rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-text shadow-lg">
          {message}
        </p>
      )}
    </div>
  );
}
