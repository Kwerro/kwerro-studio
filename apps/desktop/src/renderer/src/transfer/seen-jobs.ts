// SPDX-License-Identifier: GPL-3.0-or-later

const SEEN_KEY = 'burrowly.seenJobs';
const SEEN_KEPT = 100;

/** Jobs end with the app, so what was seen need only outlast a reload of the window. */
export function seenJobs(): string[] {
  try {
    const seen: unknown = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? '[]');
    return Array.isArray(seen) ? seen.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function markSeen(jobId: string): void {
  try {
    sessionStorage.setItem(SEEN_KEY, JSON.stringify([...seenJobs(), jobId].slice(-SEEN_KEPT)));
  } catch {
    // A job seen again after a reload does no harm.
  }
}
