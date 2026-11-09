// SPDX-License-Identifier: GPL-3.0-or-later

import { dumpTask } from './dump-task';
import { exportTask } from './export-task';
import { gridfsDownloadTask, gridfsUploadTask } from './gridfs-task';
import type { DataTask } from './host';
import { importInspectTask, importTask } from './import-task';
import { restoreInspectTask, restoreTask } from './restore-task';

/** What a data host can be asked to do. A name not listed here ends the host. */
export const dataTasks: Readonly<Record<string, DataTask>> = {
  dump: dumpTask,
  export: exportTask,
  'gridfs-download': gridfsDownloadTask,
  'gridfs-upload': gridfsUploadTask,
  import: importTask,
  'import-inspect': importInspectTask,
  restore: restoreTask,
  'restore-inspect': restoreInspectTask,
};
