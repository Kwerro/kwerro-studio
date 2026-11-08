// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fieldOf, leafText, parseCanonical, type BsonValue } from '@burrowly/core';
import type { GridfsPreviewResponse, JobInfo, JobReport } from '@burrowly/shared';
import { Button, Checkbox, ConfirmDialog, Dialog, Field, Input, cn } from '@burrowly/ui';
import { useReadOnly } from '../edit/edit-queries';
import { errorMessage } from '../error-message';
import { formatBytes, formatCount } from '../format';
import { t } from '../i18n';
import { cancellable, collectionQueryKey } from './document-queries';
import { bucketOf } from './gridfs-buckets';
import type { CollectionTab } from './store';

/*
 * A GridFS bucket's files, in the collection tab of its `<bucket>.files`:
 * listed, filtered by name and paged with `browse:find`; uploaded and saved
 * as jobs (with progress and Stop) through main's dialogs; previewed; and
 * deleted, several only with the bucket's name typed.
 */

const PAGE = 50;

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface FileRow {
  id: string;
  filename: string;
  length: number;
  uploadDate?: string;
  contentType?: string;
}

function numberOf(value: BsonValue | undefined): number {
  if (!value) return 0;
  if (value.type === 'int32' || value.type === 'int64' || value.type === 'double') {
    return Number(value.value);
  }
  return 0;
}

function rowOf(text: string): FileRow {
  const document = parseCanonical(text);
  const id = fieldOf(document, '_id');
  const filename = fieldOf(document, 'filename');
  const uploaded = fieldOf(document, 'uploadDate');
  const metadata = fieldOf(document, 'metadata');
  const type = fieldOf(document, 'contentType') ?? (metadata && fieldOf(metadata, 'contentType'));
  // The id goes back to main exactly as it came, canonical Extended JSON.
  const parsed = JSON.parse(text) as { _id?: unknown };
  return {
    id: JSON.stringify(parsed._id ?? null),
    filename: filename?.type === 'string' ? filename.value : id ? leafText(id) : '',
    length: numberOf(fieldOf(document, 'length')),
    ...(uploaded?.type === 'date' && {
      uploadDate: new Date(Number(uploaded.ms)).toLocaleString('en'),
    }),
    ...(type?.type === 'string' && { contentType: type.value }),
  };
}

const isRunning = (job: JobInfo) => job.state === 'running' || job.state === 'cancelling';

export function FilesPanel({ tab }: { tab: CollectionTab }) {
  const bucket = bucketOf(tab.collection) ?? 'fs';
  const target = { connectionId: tab.connectionId, database: tab.database, bucket };
  const readOnly = useReadOnly(tab.connectionId);
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [skip, setSkip] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [previewing, setPreviewing] = useState<FileRow | null>(null);
  const [deleting, setDeleting] = useState<FileRow[] | null>(null);
  const [uploading, setUploading] = useState<{
    sourceId: string;
    name: string;
    size: number;
  } | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const jobs = useBucketJobs(tab, bucket);

  const filter = name.trim()
    ? JSON.stringify({ filename: { $regex: escapeRegex(name.trim()), $options: 'i' } })
    : '{}';
  const listKey = [...collectionQueryKey(tab), 'gridfs', filter, skip] as const;
  const list = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.browse.find({
          requestId,
          connectionId: tab.connectionId,
          database: tab.database,
          collection: tab.collection,
          sort: [['uploadDate', -1]],
          skip,
          limit: PAGE,
          query: {
            filter,
            projection:
              '{ _id: 1, filename: 1, length: 1, uploadDate: 1, contentType: 1, "metadata.contentType": 1 }',
          },
        }),
      ),
    retry: false,
  });
  const rows = useMemo(() => list.data?.documents.map(rowOf) ?? [], [list.data]);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: collectionQueryKey(tab) });

  // When a job of this bucket ends, the list is read again and the outcome said.
  const finishedJob = jobs.finished;
  useEffect(() => {
    if (finishedJob) refresh();
    // Refresh only when another job ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishedJob?.job.jobId]);

  const download = async (row: FileRow) => {
    setNotice(null);
    try {
      const { job } = await window.burrowly.gridfs.download({ ...target, fileId: row.id });
      if (job) jobs.adopt(job);
    } catch (error: unknown) {
      setNotice({ text: errorMessage(error), error: true });
    }
  };

  const chooseUpload = async () => {
    setNotice(null);
    try {
      const { source } = await window.burrowly.gridfs.chooseFile({});
      if (source) setUploading(source);
    } catch (error: unknown) {
      setNotice({ text: errorMessage(error), error: true });
    }
  };

  const remove = async (files: FileRow[], confirmation?: string) => {
    setDeleting(null);
    try {
      const done = await window.burrowly.edit.gridfsDelete({
        ...target,
        fileIds: files.map((file) => file.id),
        ...(confirmation !== undefined && { confirmation }),
      });
      setNotice({ text: t('files.deleted', { count: formatCount(done.files) }), error: false });
      setSelected(new Set());
    } catch (error: unknown) {
      setNotice({ text: errorMessage(error), error: true });
    }
    refresh();
  };

  const offHint = readOnly ? t('edit.off.readOnly') : undefined;
  const chosen = rows.filter((row) => selected.has(row.id));

  return (
    <div className="flex flex-col gap-3 pt-3" data-testid="files-panel">
      <p className="text-sm text-muted">{t('files.intro', { bucket })}</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('files.name')}>
          {(control) => (
            <Input
              {...control}
              value={name}
              placeholder={t('files.namePlaceholder')}
              onChange={(event) => {
                setName(event.target.value);
                setSkip(0);
              }}
              className="w-64"
            />
          )}
        </Field>
        <Button size="sm" disabled={readOnly} title={offHint} onClick={() => void chooseUpload()}>
          {t('files.upload')}
        </Button>
        <Button
          size="sm"
          variant="danger"
          disabled={readOnly || chosen.length === 0}
          title={offHint}
          onClick={() => setDeleting(chosen)}
        >
          {t('files.deleteSelected', { count: formatCount(chosen.length) })}
        </Button>
        <Button size="sm" variant="ghost" onClick={refresh}>
          {t('page.refresh')}
        </Button>
      </div>
      {notice && (
        <p
          role={notice.error ? 'alert' : 'status'}
          className={cn('text-xs', notice.error ? 'text-danger' : 'text-muted')}
        >
          {notice.text}
        </p>
      )}
      <JobsList jobs={jobs.list} reports={jobs.reports} />
      {list.error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(list.error)}
        </p>
      )}
      {list.data && rows.length === 0 && <p className="text-xs text-muted">{t('files.none')}</p>}
      {rows.length > 0 && (
        <table className="w-full text-left text-sm" aria-label={t('files.label')}>
          <thead className="text-xs text-muted">
            <tr>
              <th className="py-1 pr-3 font-medium">
                <span className="sr-only">{t('files.select')}</span>
              </th>
              <th className="py-1 pr-3 font-medium">{t('files.col.name')}</th>
              <th className="py-1 pr-3 font-medium">{t('files.col.size')}</th>
              <th className="py-1 pr-3 font-medium">{t('files.col.uploaded')}</th>
              <th className="py-1 pr-3 font-medium">{t('files.col.type')}</th>
              <th className="py-1 font-medium">
                <span className="sr-only">{t('files.col.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-t border-border align-top" data-testid="file-row">
                <td className="py-1 pr-3">
                  <Checkbox
                    label={
                      <span className="sr-only">
                        {t('files.selectOne', { name: row.filename })}
                      </span>
                    }
                    checked={selected.has(row.id)}
                    onChange={(event) => {
                      const on = event.target.checked;
                      setSelected((was) => {
                        const next = new Set(was);
                        if (on) next.add(row.id);
                        else next.delete(row.id);
                        return next;
                      });
                    }}
                  />
                </td>
                <td className="py-1 pr-3 font-mono text-xs break-all">{row.filename}</td>
                <td className="py-1 pr-3 text-xs tabular-nums">{formatBytes(row.length)}</td>
                <td className="py-1 pr-3 text-xs">{row.uploadDate}</td>
                <td className="py-1 pr-3 text-xs text-muted">{row.contentType}</td>
                <td className="py-1">
                  <span className="flex gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t('files.previewOne', { name: row.filename })}
                      onClick={() => setPreviewing(row)}
                    >
                      {t('files.preview')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t('files.downloadOne', { name: row.filename })}
                      onClick={() => void download(row)}
                    >
                      {t('files.download')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={readOnly}
                      title={offHint}
                      aria-label={t('files.deleteOne', { name: row.filename })}
                      onClick={() => setDeleting([row])}
                    >
                      {t('files.delete')}
                    </Button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {(skip > 0 || list.data?.hasMore) && (
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={skip === 0}
            onClick={() => setSkip(Math.max(0, skip - PAGE))}
          >
            {t('files.previous')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!list.data?.hasMore}
            onClick={() => setSkip(skip + PAGE)}
          >
            {t('files.next')}
          </Button>
        </div>
      )}
      {previewing && (
        <PreviewDialog target={target} file={previewing} onClose={() => setPreviewing(null)} />
      )}
      {uploading && (
        <UploadDialog
          source={uploading}
          onClose={() => setUploading(null)}
          onUpload={async (filename, metadata) => {
            const { job } = await window.burrowly.gridfs.upload({
              ...target,
              sourceId: uploading.sourceId,
              filename,
              ...(metadata.trim() && { metadata }),
            });
            setUploading(null);
            if (job) jobs.adopt(job);
          }}
        />
      )}
      {deleting && deleting.length === 1 && deleting[0] && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleting(null);
          }}
          title={t('files.deleteTitle', { name: deleting[0].filename })}
          description={t('files.deleteWhat', { size: formatBytes(deleting[0].length) })}
          confirmLabel={t('files.delete')}
          cancelLabel={t('indexes.cancel')}
          destructive
          onConfirm={() => void remove(deleting)}
        />
      )}
      {deleting && deleting.length > 1 && (
        <DeleteManyDialog
          bucket={bucket}
          files={deleting}
          onClose={() => setDeleting(null)}
          onDelete={(typed) => void remove(deleting, typed)}
        />
      )}
    </div>
  );
}

/** This bucket's uploads and saves, found again after a reload, with Stop and their outcome. */
function useBucketJobs(tab: CollectionTab, bucket: string) {
  const [list, setList] = useState<JobInfo[]>([]);
  const [reports, setReports] = useState<Record<string, JobReport>>({});
  const [finished, setFinished] = useState<{ job: JobInfo } | null>(null);
  useEffect(() => {
    let live = true;
    const belongs = (job: JobInfo) =>
      (job.kind === 'gridfsUpload' || job.kind === 'gridfsDownload') &&
      job.connectionId === tab.connectionId &&
      job.database === tab.database &&
      job.collection === `${bucket}.files`;
    const take = (job: JobInfo) => {
      setList((was) => [job, ...was.filter((other) => other.jobId !== job.jobId)].slice(0, 5));
      if (!isRunning(job)) {
        setFinished({ job });
        void window.burrowly.jobs
          .result({ jobId: job.jobId })
          .then(({ report }) => {
            if (live && report) setReports((was) => ({ ...was, [job.jobId]: report }));
          })
          .catch(() => undefined);
      }
    };
    const stop = window.burrowly.jobs.onProgress((job) => {
      if (belongs(job)) take(job);
    });
    void window.burrowly.jobs
      .list({})
      .then(({ jobs }) => {
        if (live) jobs.filter(belongs).forEach(take);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      stop();
    };
  }, [tab.connectionId, tab.database, bucket]);
  return { list, reports, finished, adopt: (job: JobInfo) => setList((was) => [job, ...was]) };
}

function JobsList({ jobs, reports }: { jobs: JobInfo[]; reports: Record<string, JobReport> }) {
  if (jobs.length === 0) return null;
  return (
    <ul aria-label={t('files.jobs')} className="flex flex-col gap-2">
      {jobs.map((job) => {
        const report = reports[job.jobId];
        const percent =
          job.totalBytes && job.totalBytes > 0 ? Math.round((job.bytes / job.totalBytes) * 100) : 0;
        return (
          <li key={job.jobId} className="flex items-center gap-3 text-xs" data-testid="file-job">
            <span className="w-24 shrink-0">
              {t(`files.job.${job.kind === 'gridfsUpload' ? 'upload' : 'download'}`)}
            </span>
            <div
              role="progressbar"
              aria-label={t('files.jobProgress')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="h-1.5 w-40 overflow-hidden rounded bg-hover"
            >
              <div
                className="h-full bg-primary"
                style={{ width: `${isRunning(job) ? percent : 100}%` }}
              />
            </div>
            <span className="text-muted" data-testid="file-job-state">
              {isRunning(job)
                ? t('files.jobBytes', { bytes: formatBytes(job.bytes) })
                : report?.errorCode
                  ? (report.message ?? t(`files.jobState.${job.state}`))
                  : t(`files.jobState.${job.state}`)}
            </span>
            {isRunning(job) && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void window.burrowly.jobs.cancel({ jobId: job.jobId })}
              >
                {t('files.stop')}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function PreviewDialog({
  target,
  file,
  onClose,
}: {
  target: { connectionId: string; database: string; bucket: string };
  file: FileRow;
  onClose: () => void;
}) {
  const preview = useQuery({
    queryKey: ['gridfs-preview', target, file.id] as const,
    queryFn: () => window.burrowly.gridfs.preview({ ...target, fileId: file.id }),
    retry: false,
    staleTime: Infinity,
  });
  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('files.previewTitle', { name: file.filename })}
    >
      <div data-testid="file-preview">
        {preview.isFetching && <p className="text-xs text-muted">{t('files.reading')}</p>}
        {preview.error && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(preview.error)}
          </p>
        )}
        {preview.data && <PreviewBody preview={preview.data} name={file.filename} />}
      </div>
    </Dialog>
  );
}

function PreviewBody({ preview, name }: { preview: GridfsPreviewResponse; name: string }) {
  switch (preview.kind) {
    case 'text':
      return (
        <div className="flex flex-col gap-1">
          <pre className="max-h-[28rem] overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-xs whitespace-pre-wrap">
            {preview.text}
          </pre>
          {preview.cut && <p className="text-xs text-muted">{t('files.previewCut')}</p>}
        </div>
      );
    case 'image':
      return (
        <img src={preview.dataUrl} alt={name} className="max-h-[28rem] max-w-full object-contain" />
      );
    case 'none':
      return <p className="text-sm text-muted">{t(`files.previewNone.${preview.reason}`)}</p>;
  }
}

function UploadDialog({
  source,
  onClose,
  onUpload,
}: {
  source: { name: string; size: number };
  onClose: () => void;
  onUpload: (filename: string, metadata: string) => Promise<void>;
}) {
  const [filename, setFilename] = useState(source.name);
  const [metadata, setMetadata] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={t('files.uploadTitle')}
      description={t('files.uploadWhat', { name: source.name, size: formatBytes(source.size) })}
      footer={
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
            {t('indexes.cancel')}
          </Button>
          <Button
            size="sm"
            disabled={busy || filename.trim() === ''}
            onClick={() => {
              setBusy(true);
              setError(null);
              onUpload(filename.trim(), metadata).catch((failure: unknown) => {
                setError(errorMessage(failure));
                setBusy(false);
              });
            }}
          >
            {t('files.upload')}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={t('files.storedName')}>
          {(control) => (
            <Input
              {...control}
              value={filename}
              onChange={(event) => setFilename(event.target.value)}
            />
          )}
        </Field>
        <Field label={t('files.metadata')} hint={t('files.metadataHint')}>
          {(control) => (
            <Input
              {...control}
              className="font-mono"
              value={metadata}
              placeholder="{ }"
              onChange={(event) => setMetadata(event.target.value)}
            />
          )}
        </Field>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function DeleteManyDialog({
  bucket,
  files,
  onClose,
  onDelete,
}: {
  bucket: string;
  files: FileRow[];
  onClose: () => void;
  onDelete: (typed: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const total = files.reduce((sum, file) => sum + file.length, 0);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('files.deleteManyTitle', { count: formatCount(files.length) })}
      description={t('files.deleteManyWhat', { size: formatBytes(total) })}
      footer={
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t('indexes.cancel')}
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={typed !== bucket}
            onClick={() => onDelete(typed)}
          >
            {t('files.delete')}
          </Button>
        </div>
      }
    >
      <Field label={t('files.typeBucket', { bucket })}>
        {(control) => (
          <Input
            {...control}
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        )}
      </Field>
    </Dialog>
  );
}
