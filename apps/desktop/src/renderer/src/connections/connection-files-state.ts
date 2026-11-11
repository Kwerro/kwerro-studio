// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import type { ConnectionImportResponse } from '@burrowly/shared';
import { errorMessage } from '../error-message';

/** The export dialog, open or not, and the last import's report. */
export const useConnectionFilesUi = create<{
  exportOpen: boolean;
  importing: boolean;
  report: ConnectionImportResponse | { error: string } | null;
}>(() => ({ exportOpen: false, importing: false, report: null }));

export const openConnectionExport = (): void => useConnectionFilesUi.setState({ exportOpen: true });

/** Asks main for a file (its Open dialog), saves what it holds, and shows a report. */
export async function importConnections(onDone: () => void): Promise<void> {
  if (useConnectionFilesUi.getState().importing) return;
  useConnectionFilesUi.setState({ importing: true });
  try {
    const report = await window.burrowly.connections.importFile();
    useConnectionFilesUi.setState({ report: report.path === null ? null : report });
    if (report.imported > 0) onDone();
  } catch (error: unknown) {
    useConnectionFilesUi.setState({ report: { error: errorMessage(error) } });
  } finally {
    useConnectionFilesUi.setState({ importing: false });
  }
}
