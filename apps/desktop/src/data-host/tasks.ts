// SPDX-License-Identifier: GPL-3.0-or-later

import { exportTask } from './export-task';
import type { DataTask } from './host';

/** What a data host can be asked to do. A name not listed here ends the host. */
export const dataTasks: Readonly<Record<string, DataTask>> = { export: exportTask };
