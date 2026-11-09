// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import type { UpdateStatus } from '@burrowly/shared';

/** Where updating stands, as main last said (null until it has). */
export const useUpdateStatus = create<{ status: UpdateStatus | null }>()(() => ({
  status: null,
}));

/** Follows main's update status for as long as the page lives. */
export function followUpdateStatus(): () => void {
  return window.burrowly.updates.onStatus((status) => useUpdateStatus.setState({ status }));
}
