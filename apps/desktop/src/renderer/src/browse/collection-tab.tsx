// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fieldOf, inlineLiteralText, type BsonValue } from '@kwerro/core';
import { pageSizes, type ExplainVerbosity, type Sort } from '@kwerro/shared';
import {
  Button,
  ConfirmDialog,
  Select,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Menu,
  cn,
} from '@kwerro/ui';
import { NotConnected } from '../connections/not-connected';
import { useConnectionList } from '../connections/queries';
import { useConnectionState } from '../connections/store';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t, type MessageKey } from '../i18n';
import { schemaOfDocuments } from '@kwerro/core';
import { PipelinePanel } from '../aggregate/pipeline-panel';
import { QueryBar } from '../query/query-bar';
import { schemaQueryOptions, useSchema } from '../query/schema-queries';
import {
  closeResult,
  openQuery,
  queryToSave,
  resetQuery,
  writeResult,
  explainQuery,
  runQuery,
  selectResult,
  switchEditorMode,
  withResultSort,
  type RunTarget,
} from '../query/query-state';
import {
  collectionQueryKey,
  resultsQueryKeys,
  shownTarget,
  useDocumentCount,
  useDocumentPage,
  useResultPages,
  type DocumentPage,
} from './document-queries';
import { IndexesPanel, StatsPanel, ValidationPanel } from './collection-panels';
import { SchemaPanel } from './schema-panel';
import { FilesPanel } from './files-panel';
import { bucketOf } from './gridfs-buckets';
import { AddValueDialog } from '../edit/add-value-dialog';
import { EditDocumentDialog } from '../edit/edit-document-dialog';
import { ViewDocumentDialog } from '../edit/view-document-dialog';
import { EditNotice } from '../edit/edit-notice';
import { useEditability, useShardKey } from '../edit/edit-queries';
import { tabEditNotice } from '../edit/editability';
import { DraftStrip } from '../edit/draft-strip';
import { draftKey, useDrafts } from '../edit/drafts';
import { BulkDialog } from '../edit/bulk-dialog';
import { ChangesPopover } from '../edit/changes-popover';
import { UNDO_OUTCOMES, undoListKey } from '../edit/undo-queries';
import { InsertDocumentDialog } from '../edit/insert-document-dialog';
import { samePlace, useInlineEditing, type InlineEditing } from '../edit/inline-editing';
import { InlineNameEditor, InlineValueEditor } from '../edit/value-editor';
import { ExportDialog } from './export-dialog';
import { ImportDialog } from '../transfer/import-dialog';
import { ImportButton } from '../transfer/import-button';
import { useImportRequest } from '../transfer/import-request';
import { isFinished } from '../transfer/import-model';
import { useImportJob } from '../transfer/use-import-job';
import { DocumentTreeView, type TreeEditing } from './document-tree-view';
import { JsonView } from './json-view';
import {
  cycleSort,
  firstPage,
  nextPage,
  previousPage,
  shownRange,
  withPageSize,
} from './page-state';
import { browseKey, collectionsQuery } from './queries';
import { isOpen } from './sidebar-tree';
import {
  collectionSections,
  useBrowseUi,
  type CollectionSection,
  type CollectionTab,
  type TabQuery,
} from './store';
import { TableView, type TableEditing } from './table-view';
import { idFilter, selectedIds, useRowSelection, type RowSelection } from './row-selection';
import { ColumnsMenu } from './columns-menu';
import { copyDocuments } from './copy-menu';
import { tableColumns } from './document-rows';
import { JsonModeSwitch, ViewSwitch } from './view-switches';
import { PipelineWriteDialog } from '../aggregate/write-dialog';
import { ScriptWriteDialog } from '../query/script-write-dialog';
import { WriteSummaryPanel } from '../query/write-summary-panel';
import { ScriptPipelineResults } from '../query/script-pipeline-results';
import { EditorSplitter } from '../query/editor-splitter';
import { useScriptHeight } from '../query/script-height';
import { WatchPanel } from '../query/watch-panel';
import { startWatchStreams, streamKey, useWatchStreams } from '../query/watch-streams';
import { ScriptResultPanel } from '../query/script-result-panel';
import {
  scriptResultSize,
  useAggregateCount,
  useAggregatePage,
  useAggregatePages,
  useScriptResults,
} from '../query/script-results';
import type { ScriptWrite } from '../query/query-state';

/** One open collection: its documents, statistics, indexes and validation rules. */
export function CollectionTabView({ tab }: { tab: CollectionTab }) {
  // Change streams follow the tabs from here on (once, whichever tab shows first).
  useEffect(startWatchStreams, []);
  const { data } = useConnectionList();
  const connection = data?.connections.find((c) => c.profile.id === tab.connectionId)?.profile;
  const { status } = useConnectionState(tab.connectionId);
  const open = isOpen(status);

  return (
    <section className="flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-3 pb-2">
        <h2 className="text-lg font-semibold break-all">
          {tab.database}.{tab.collection}
        </h2>
        <p className="text-xs text-muted">
          {t(`collection.type.${tab.type}`)}
          {connection && ` · ${t('collection.on', { connection: connection.name })}`}
        </p>
      </header>
      {open ? <Sections tab={tab} /> : <NotConnected connectionId={tab.connectionId} />}
    </section>
  );
}

function Sections({ tab }: { tab: CollectionTab }) {
  const updateTab = useBrowseUi((ui) => ui.updateTab);
  const queryClient = useQueryClient();
  const panelClass = 'min-h-0 flex-1 overflow-auto px-4 pb-6';
  return (
    <Tabs
      value={tab.section}
      onValueChange={(section) =>
        updateTab(tab.id, () => ({ section: section as CollectionSection }))
      }
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4">
        <TabsList aria-label={t('section.label')} className="flex-1 border-b-0!">
          {collectionSections
            .filter((section) => section !== 'files' || bucketOf(tab.collection) !== null)
            .map((section) => (
              <TabsTrigger key={section} value={section}>
                {t(`section.${section}`)}
              </TabsTrigger>
            ))}
        </TabsList>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            for (const target of readTargets(tab)) {
              void queryClient.invalidateQueries({ queryKey: collectionQueryKey(target) });
            }
          }}
        >
          {t('page.refresh')}
        </Button>
      </div>
      {/* The documents fill the panel and scroll inside their view. */}
      <TabsContent value="documents" className="min-h-0 flex-1 gap-0! pt-0!">
        <Documents tab={tab} />
      </TabsContent>
      <TabsContent value="aggregation" className="min-h-0 flex-1 gap-0! pt-0!">
        <PipelinePanel tab={tab} />
      </TabsContent>
      <TabsContent value="stats" className={panelClass}>
        <StatsPanel tab={tab} />
      </TabsContent>
      <TabsContent value="indexes" className={panelClass}>
        <IndexesPanel tab={tab} />
      </TabsContent>
      <TabsContent value="schema" className={panelClass}>
        <SchemaPanel tab={tab} />
      </TabsContent>
      {/* Only buckets have files: no panel without its tab. */}
      {bucketOf(tab.collection) !== null && (
        <TabsContent value="files" className={panelClass}>
          <FilesPanel tab={tab} />
        </TabsContent>
      )}
      <TabsContent value="validation" className={panelClass}>
        <ValidationPanel tab={tab} />
      </TabsContent>
    </Tabs>
  );
}

function Documents({ tab }: { tab: CollectionTab }) {
  // A statement other than a plain find has one result from main, not pages.
  const shownView = tab.results[tab.activeResult];
  const shownRun = shownView?.run ?? 'find';
  const scriptShown = shownRun === 'script';
  const aggregateShown = shownRun === 'aggregate';
  const page = useDocumentPage(tab, shownRun === 'find');
  const count = useDocumentCount(tab, shownRun === 'find');
  const scriptResults = useScriptResults(tab);
  const scriptResult = scriptShown ? scriptResults[tab.activeResult] : undefined;
  // An aggregate pages through its output, read-only, as Milestone 6's runs do.
  const aggregatePage = useAggregatePage(tab, aggregateShown);
  const aggregateCount = useAggregateCount(tab, aggregateShown);
  const running =
    page.isFetching ||
    aggregatePage.isFetching ||
    scriptResults.some((result) => result.isFetching);
  /** A write (a pipeline ending in $out or $merge, or a write method), waiting in its dialog. */
  const [scriptWrite, setScriptWrite] = useState<ScriptWrite | null>(null);
  const editable = useEditability(tab);
  const updateTab = useBrowseUi((ui) => ui.updateTab);
  const queryClient = useQueryClient();
  const update = (change: (query: TabQuery) => Partial<TabQuery>) => updateTab(tab.id, change);
  const scriptHeight = useScriptHeight((state) => state.height);
  const shown = page.data?.documents.length ?? 0;
  const filtered = tab.applied.filter.trim() !== '' || tab.applied.skip > 0;
  // The collection is sampled for autocomplete once the query editor is first used.
  const [schemaWanted, setSchemaWanted] = useState(false);
  const schema = useSchema(tab, schemaWanted);
  // Fields on screen stand in for a sample only while they are the tab's collection's.
  const pageDocuments = tab.resultSource ? undefined : page.data?.documents;
  const pageFields = useMemo(() => schemaOfDocuments(pageDocuments ?? []), [pageDocuments]);
  const sampled = schema.data && schema.data.fields.length > 0 ? schema.data : undefined;

  // The database's collections: offered after db. in scripts, and their types for counting.
  const listed = useQuery(collectionsQuery(tab.connectionId, tab.database)).data?.collections;
  const collections = useMemo(() => listed?.map((entry) => entry.name) ?? [], [listed]);
  const typeOf = (name: string) =>
    listed?.find((entry) => entry.name === name)?.type ??
    (name === tab.collection ? tab.type : 'collection');
  const fieldsFor = useCallback(
    async (collection: string) => {
      const result = await queryClient.fetchQuery(schemaQueryOptions({ ...tab, collection }));
      return { fields: result.fields, sampled: result.sampled };
    },
    // Only where the collection lives matters, not the rest of the tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, tab.connectionId, tab.database],
  );

  const library = useMemo(
    () => ({ connectionId: tab.connectionId, database: tab.database, collection: tab.collection }),
    [tab.connectionId, tab.database, tab.collection],
  );

  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  // The tree's "Import into a new collection…" opens this tab with its dialog showing.
  const importRequested = useImportRequest((request) => request.tabId === tab.id);
  const [editing, setEditing] = useState<BsonValue | null>(null);
  const [viewing, setViewing] = useState<{ document: BsonValue; id: BsonValue | undefined } | null>(
    null,
  );
  /** What the last change did, with the id that undoes it when it can be. */
  const [editNotice, setEditNotice] = useState<{ key: MessageKey; undoId?: string } | null>(null);
  const notify = (key: MessageKey, undoId?: string) =>
    setEditNotice(undoId ? { key, undoId } : { key });
  useEffect(() => {
    if (!editNotice) return;
    // Long enough to reach Undo; Changes keeps it afterwards.
    const timer = setTimeout(() => setEditNotice(null), editNotice.undoId ? 10_000 : 4_000);
    return () => clearTimeout(timer);
  }, [editNotice]);
  const editTarget = shownTarget(tab);
  /** A new document, or a copy of the one with this _id. */
  const [inserting, setInserting] = useState<{ cloneOf?: BsonValue } | null>(null);
  const [deleting, setDeleting] = useState<BsonValue | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const inline = useInlineEditing({
    tab,
    documents: page.data?.documents,
    editable,
    shardKey: useShardKey(tab),
    viewDocument: (document, id) => setViewing({ document, id }),
    editDocument: setEditing,
    cloneDocument: (cloneOf) => setInserting({ cloneOf }),
    deleteDocument: setDeleting,
    onNotice: notify,
  });
  const writeTarget = {
    connectionId: editTarget.connectionId,
    database: editTarget.database,
    collection: editTarget.collection,
  };
  /** After a write: the page refreshes in place, with the same query, page and expanded rows. */
  const refreshAfterWrite = () => {
    for (const queryKey of resultsQueryKeys(editTarget)) {
      void queryClient.invalidateQueries({ queryKey });
    }
    void queryClient.invalidateQueries({ queryKey: undoListKey(tab.connectionId) });
  };
  const importJob = useImportJob(writeTarget);
  const importedId =
    importJob.job?.kind === 'import' && isFinished(importJob.job) ? importJob.job.jobId : null;
  const refreshedImport = useRef<string | null>(null);
  useEffect(() => {
    if (!importedId || refreshedImport.current === importedId) return;
    refreshedImport.current = importedId;
    refreshAfterWrite();
    // An import may have created the collection: the tree lists it from now on.
    void queryClient.invalidateQueries({
      queryKey: collectionsQuery(tab.connectionId, tab.database).queryKey,
    });
  });
  const undo = async (undoId: string) => {
    setWriteError(null);
    try {
      const { outcome } = await window.kwerro.edit.undo({ undoId });
      notify(UNDO_OUTCOMES[outcome]);
      // Undo may touch another collection of the connection; refresh them all.
      void queryClient.invalidateQueries({ queryKey: browseKey(tab.connectionId) });
      void queryClient.invalidateQueries({ queryKey: undoListKey(tab.connectionId) });
    } catch (error: unknown) {
      setWriteError(t('edit.undo.failed', { message: errorMessage(error) }));
    }
  };
  const deleteDocument = async (id: BsonValue) => {
    setWriteError(null);
    try {
      const { outcome, undoId } = await window.kwerro.edit.deleteDocument({
        ...writeTarget,
        id: inlineLiteralText(id),
      });
      notify(outcome === 'deleted' ? 'edit.deleted' : 'edit.alreadyGone', undoId);
      useDrafts.getState().remove(tab.id, [draftKey(editTarget.collection, id)]);
      refreshAfterWrite();
    } catch (error: unknown) {
      setWriteError(t('edit.delete.failed', { message: errorMessage(error) }));
    }
  };
  const tabOff = tabEditNotice(editable) !== null;
  const insertOff = tabOff ? undefined : editable.insert;
  /** A bulk change: of what the shown filter matches, or of the documents selected (by _id). */
  const [bulk, setBulk] = useState<{ kind: 'update' | 'delete'; selectedFilter?: string } | null>(
    null,
  );
  const rows = useRowSelection(page.data?.documents, inline.shown.length);
  const canSelect = !tabOff && editable.bulkDelete === null;
  const selectedIdList = canSelect ? selectedIds(inline.shown, rows.selected) : [];
  const ticked = canSelect ? rows.selected.indexes.size : 0;

  const run = (target: RunTarget): string | null => {
    const result = runQuery(tab, tab.collection, target, typeOf);
    if (!result.ok) {
      if (result.openOptions) update(() => ({ optionsOpen: true }));
      return result.notice;
    }
    if (result.write) setScriptWrite(result.write);
    else update(() => result.update);
    return null;
  };
  const explain = (target: RunTarget, verbosity: ExplainVerbosity): string | null => {
    const result = explainQuery(tab, tab.collection, target, verbosity, typeOf);
    if (!result.ok) {
      if (result.openOptions) update(() => ({ optionsOpen: true }));
      return result.notice;
    }
    update(() => result.update);
    return null;
  };
  const stop = () => {
    for (const target of readTargets(tab)) {
      for (const queryKey of resultsQueryKeys(target)) {
        void queryClient.cancelQueries({ queryKey });
      }
    }
  };

  return (
    <>
      <QueryBar
        collection={tab.collection}
        mode={tab.editorMode}
        draft={tab.draft}
        script={tab.script}
        optionsOpen={tab.optionsOpen}
        running={running}
        onDraftChange={(draft) => update(() => ({ draft }))}
        onScriptChange={(script) => update(() => ({ script }))}
        onModeChange={(mode) => {
          update((query) => switchEditorMode(query, mode, tab.collection));
          return null;
        }}
        onOptionsOpenChange={(optionsOpen) => update(() => ({ optionsOpen }))}
        onRun={run}
        onExplain={explain}
        onStop={stop}
        onReset={() => update((query) => resetQuery(query, tab.collection))}
        fields={sampled?.fields ?? pageFields}
        sampled={sampled?.sampled ?? 0}
        collections={collections}
        fieldsFor={fieldsFor}
        onEditorFocus={() => setSchemaWanted(true)}
        library={library}
        queryToSave={() => queryToSave(tab)}
        onOpenQuery={(query) => {
          const opened = openQuery(tab, tab.collection, query);
          update(() => opened.update);
          return opened.cursor;
        }}
        scriptHeight={tab.editorMode === 'script' ? scriptHeight : null}
      />
      {tab.editorMode === 'script' && (
        <EditorSplitter
          editorLabel={t('query.script')}
          height={scriptHeight}
          onChange={(height) => useScriptHeight.setState({ height })}
        />
      )}
      {tab.results.length > 0 && (
        <ResultTabs
          tab={tab}
          onSelect={(index) => update((query) => selectResult(query, index))}
          onClose={(index) => update((query) => closeResult(query, index))}
        />
      )}
      {scriptWrite?.kind === 'statement' && (
        <ScriptWriteDialog
          tab={tab}
          write={scriptWrite}
          onDone={(written) => {
            setScriptWrite(null);
            update((query) => writeResult(query, scriptWrite, written, tab.collection, typeOf));
            // A write may change any collection of the connection, or add or drop one.
            void queryClient.invalidateQueries({ queryKey: browseKey(tab.connectionId) });
          }}
          onClose={(changed) => {
            setScriptWrite(null);
            if (changed)
              void queryClient.invalidateQueries({ queryKey: browseKey(tab.connectionId) });
          }}
        />
      )}
      {scriptWrite?.kind === 'pipeline' && (
        <PipelineWriteDialog
          tab={tab}
          pipeline="[]"
          script={scriptWrite.script}
          collection={scriptWrite.collection}
          onClose={(changed) => {
            setScriptWrite(null);
            // The target may be any collection of the connection, or a new one.
            if (changed)
              void queryClient.invalidateQueries({ queryKey: browseKey(tab.connectionId) });
          }}
        />
      )}
      {scriptShown ? (
        <ScriptResultPanel
          tab={tab}
          result={scriptResult?.data}
          isFetching={scriptResult?.isFetching ?? false}
          error={scriptResult?.error}
          onRetry={() => void scriptResult?.refetch()}
          onStop={stop}
          label={shownView?.label ?? ''}
          explains={tab.results.flatMap((view, index) => {
            const data = scriptResults[index]?.data;
            return data?.kind === 'explain' && index !== tab.activeResult
              ? [{ key: `${tab.runId}:${index}`, label: view.label, plan: data.plan }]
              : [];
          })}
        />
      ) : aggregateShown ? (
        <ScriptPipelineResults
          tab={tab}
          page={aggregatePage}
          count={aggregateCount}
          onStop={stop}
        />
      ) : shownView?.run === 'watch' ? (
        <WatchPanel tab={tab} streamKey={streamKey(tab, shownView, tab.activeResult)} />
      ) : shownView?.run === 'write' && shownView.written ? (
        <WriteSummaryPanel written={shownView.written} />
      ) : (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
            <Button
              size="sm"
              variant="secondary"
              aria-label={t('page.first')}
              disabled={tab.skip === 0}
              onClick={() => update(firstPage)}
            >
              «
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-label={t('page.previous')}
              disabled={tab.skip === 0}
              onClick={() => update(previousPage)}
            >
              ‹
            </Button>
            <RangeText
              tab={tab}
              page={page.data}
              total={count.data?.count ?? null}
              estimated={count.data?.estimated ?? false}
            />
            <Button
              size="sm"
              variant="secondary"
              aria-label={t('page.next')}
              disabled={!page.data?.hasMore || page.isPlaceholderData}
              onClick={() => update((query) => nextPage(query, shown))}
            >
              ›
            </Button>
            <label className="ml-2 flex items-center gap-1.5 text-xs whitespace-nowrap text-muted">
              {t('page.size')}
              <Select
                value={tab.pageSize}
                onChange={(event) => update(() => withPageSize(Number(event.target.value)))}
                // The shared control is h-9; the toolbar uses compact controls.
                className="h-7! w-auto py-0! text-xs"
              >
                {pageSizes.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </Select>
            </label>
            <SortChip
              sort={tab.sort}
              onClear={() => update((query) => withResultSort(query, []))}
            />
            <div className="ml-auto flex items-center gap-2">
              {editNotice && (
                <span className="flex items-center gap-1 text-xs text-success" role="status">
                  {t(editNotice.key)}
                  {editNotice.undoId && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        const { undoId } = editNotice;
                        setEditNotice(null);
                        if (undoId) void undo(undoId);
                      }}
                    >
                      {t('edit.undo')}
                    </Button>
                  )}
                </span>
              )}
              {page.isFetching && (
                <span className="text-xs text-muted" role="status">
                  {t('page.loading')}
                </span>
              )}
              <EditNotice editable={editable} />
              {tab.view === 'json' && (
                <JsonModeSwitch
                  mode={tab.jsonMode}
                  onChange={(jsonMode) => update(() => ({ jsonMode }))}
                />
              )}
              {tab.view === 'table' && shown > 0 && (
                <ColumnsMenu
                  columns={tableColumns(inline.shown)}
                  hidden={tab.hiddenColumns ?? []}
                  onChange={(hiddenColumns) => update(() => ({ hiddenColumns }))}
                />
              )}
              {shown > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  title={t('copy.allHint', { count: formatCount(shown) })}
                  onClick={() => void copyDocuments(inline.shown, tab.jsonMode)}
                >
                  {t('copy.all')}
                </Button>
              )}
              <ViewSwitch view={tab.view} onChange={(view) => update(() => ({ view }))} />
              {insertOff !== undefined && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={insertOff !== null}
                  title={insertOff ? t(insertOff) : undefined}
                  onClick={() => setInserting({})}
                >
                  {t('edit.insert.open')}
                </Button>
              )}
              {!tabOff && (
                <ChangesPopover
                  connectionId={tab.connectionId}
                  onUndo={(undoId) => void undo(undoId)}
                />
              )}
              {ticked > 0 && (
                <>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={selectedIdList.length === 0}
                    title={t(selectedIdList.length === 0 ? 'select.noId' : 'select.deleteHint')}
                    onClick={() =>
                      setBulk({ kind: 'delete', selectedFilter: idFilter(selectedIdList) })
                    }
                  >
                    {t('select.deleteOpen', { count: formatCount(ticked) })}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={rows.clear}>
                    {t('select.clear')}
                  </Button>
                </>
              )}
              {!tabOff && (
                <Menu
                  trigger={
                    <Button size="sm" variant="secondary">
                      {t('edit.bulk.menu')} ▾
                    </Button>
                  }
                  items={[
                    {
                      label: t('edit.bulk.updateOpen'),
                      onSelect: () => setBulk({ kind: 'update' }),
                      disabled: editable.bulkUpdate !== null,
                      ...(editable.bulkUpdate && { hint: t(editable.bulkUpdate) }),
                    },
                    {
                      label: t('edit.bulk.deleteOpen'),
                      onSelect: () => setBulk({ kind: 'delete' }),
                      disabled: editable.bulkDelete !== null,
                      destructive: true,
                      ...(editable.bulkDelete && { hint: t(editable.bulkDelete) }),
                    },
                  ]}
                />
              )}
              <ImportButton
                job={importJob.job}
                off={editable.insert}
                onOpen={() => setImporting(true)}
              />
              <Button size="sm" variant="secondary" onClick={() => setExporting(true)}>
                {t('export.open')}
              </Button>
            </div>
          </div>
          {page.isError && (
            <div
              role="alert"
              className="flex items-center gap-3 bg-danger-soft px-4 py-2 text-sm text-danger"
            >
              {t('page.failed', { message: errorMessage(page.error) })}
              <Button size="sm" variant="secondary" onClick={() => void page.refetch()}>
                {t('page.retry')}
              </Button>
            </div>
          )}
          {page.data?.truncatedBySize && (
            <p role="status" className="bg-warning-soft px-4 py-1.5 text-xs text-warning">
              {t('page.truncated')}
            </p>
          )}
          {writeError && (
            <p role="alert" className="bg-danger-soft px-4 py-1.5 text-xs text-danger">
              {writeError}
            </p>
          )}
          <DraftStrip inline={inline} />
          {inserting && (
            <InsertDocumentDialog
              target={writeTarget}
              {...(inserting.cloneOf !== undefined && { cloneOf: inserting.cloneOf })}
              onClose={() => setInserting(null)}
              onDone={(undoId) => {
                setInserting(null);
                notify('edit.inserted', undoId);
                refreshAfterWrite();
              }}
            />
          )}
          {bulk && (
            <BulkDialog
              target={writeTarget}
              kind={bulk.kind}
              filter={bulk.selectedFilter ?? tab.applied.filter}
              selected={bulk.selectedFilter !== undefined}
              onClose={(changed) => {
                setBulk(null);
                if (changed && bulk.selectedFilter !== undefined) rows.clear();
                if (changed) refreshAfterWrite();
              }}
            />
          )}
          <ConfirmDialog
            open={deleting !== null}
            onOpenChange={(open) => !open && setDeleting(null)}
            title={t('edit.delete.title')}
            description={t('edit.delete.description', {
              id: deleting ? inlineLiteralText(deleting) : '',
              collection: editTarget.collection,
            })}
            confirmLabel={t('edit.delete.confirm')}
            cancelLabel={t('edit.document.cancel')}
            onConfirm={() => {
              if (deleting) void deleteDocument(deleting);
              setDeleting(null);
            }}
            destructive
          />
          {inline.adding && (
            <AddValueDialog
              kind={inline.adding.kind}
              isTaken={(name) => (inline.adding ? inline.isTaken(inline.adding, name) : false)}
              onAdd={inline.finishAdd}
              onClose={inline.cancelAdd}
            />
          )}
          {viewing && (
            <ViewDocumentDialog
              target={writeTarget}
              document={viewing.document}
              id={viewing.id}
              onClose={() => setViewing(null)}
            />
          )}
          {editing && (
            <EditDocumentDialog
              target={writeTarget}
              id={editing}
              onClose={() => setEditing(null)}
              onDone={({ outcome, undoId }) => {
                setEditing(null);
                notify(outcome === 'saved' ? 'edit.saved' : 'edit.unchanged', undoId);
                refreshAfterWrite();
              }}
            />
          )}
          {exporting && (
            <ExportDialog
              source={{
                connectionId: tab.connectionId,
                database: tab.database,
                collection: shownTarget(tab).collection,
                query: tab.applied,
                sort: tab.sort,
              }}
              filtered={filtered || tab.applied.limit > 0}
              jsonMode={tab.jsonMode}
              onClose={() => setExporting(false)}
            />
          )}
          {(importing || importRequested) && (
            <ImportDialog
              target={writeTarget}
              job={importJob.job}
              report={importJob.report}
              onStarted={importJob.adopt}
              onDismiss={importJob.dismiss}
              onClose={() => {
                setImporting(false);
                useImportRequest.getState().clear();
              }}
            />
          )}
          {/* The splitter above sizes the script editor against this. */}
          <div className="min-h-0 flex-1" data-results-area>
            {page.data === undefined ? (
              !page.isError && (
                <p className="p-4 text-sm text-muted">{t('page.loadingDocuments')}</p>
              )
            ) : shown === 0 ? (
              <p className="p-4 text-sm text-muted">
                {t(tab.skip > 0 ? 'page.noMore' : filtered ? 'page.noMatch' : 'page.empty')}
              </p>
            ) : (
              <DocumentViewFor
                tab={tab}
                documents={inline.shown}
                memoryKey={page.data.documents}
                inline={inline}
                {...(canSelect && { selection: rows.selection })}
                onSort={(field, additive) =>
                  update((query) => withResultSort(query, cycleSort(query.sort, field, additive)))
                }
              />
            )}
          </div>
        </>
      )}
    </>
  );
}

/** The tree's in-place editing, wired to the tab's staged changes. */
function treeEditing(inline: InlineEditing): TreeEditing {
  return {
    actions: (row, index) => inline.actionsFor({ index, path: row.path }),
    editorFor: (row, index) => {
      const { editing } = inline;
      if (!editing || !samePlace(editing, { index, path: row.path })) return null;
      if (editing.kind === 'value') {
        return {
          kind: 'value',
          node: (
            <InlineValueEditor
              value={row.value}
              onCommit={inline.commitValue}
              onCancel={inline.cancelEdit}
            />
          ),
        };
      }
      const parent = { index, path: row.path.slice(0, -1) };
      return {
        kind: 'name',
        node: (
          <InlineNameEditor
            name={String(row.path.at(-1))}
            isTaken={(name) => inline.isTaken(parent, name)}
            onCommit={inline.commitName}
            onCancel={inline.cancelEdit}
          />
        ),
      };
    },
    edit: (row, index) => inline.startEdit({ index, path: row.path, kind: 'value' }),
    remove: (row, index) => inline.remove({ index, path: row.path }),
    save: inline.saveDocument,
    isChanged: (row, index) => inline.isChanged({ index, path: row.path }),
    isEdited: inline.isEdited,
    editingKey: inline.editingKey,
  };
}

/** The table's in-place editing of top-level values. */
function tableEditing(inline: InlineEditing): TableEditing {
  return {
    actions: (index, field) =>
      inline.actionsFor({ index, path: field === undefined ? [] : [field] }, { rename: false }),
    editorFor: (index, field) => {
      const { editing } = inline;
      const document = inline.shown[index];
      const value = document && fieldOf(document, field);
      if (!editing || !value || editing.kind !== 'value') return null;
      if (!samePlace(editing, { index, path: [field] })) return null;
      return (
        <InlineValueEditor
          value={value}
          onCommit={inline.commitValue}
          onCancel={inline.cancelEdit}
        />
      );
    },
    edit: (index, field) => inline.startEdit({ index, path: [field], kind: 'value' }),
    isChanged: (index, field) => inline.isChanged({ index, path: [field] }),
    isEdited: inline.isEdited,
  };
}

function DocumentViewFor({
  tab,
  documents,
  memoryKey,
  inline,
  selection,
  onSort,
}: {
  /** Tick boxes on the documents, when they can be deleted. */
  selection?: RowSelection;
  tab: CollectionTab;
  documents: DocumentPage['documents'];
  /** The fetched page, which keeps each view's scroll across a switch of view. */
  memoryKey: object;
  inline: InlineEditing;
  onSort: (field: string, additive: boolean) => void;
}) {
  const firstNumber = tab.skip + 1;
  switch (tab.view) {
    case 'tree':
      // A new page starts with fresh expansion state.
      return (
        <DocumentTreeView
          key={tab.skip}
          documents={documents}
          firstNumber={firstNumber}
          memoryKey={memoryKey}
          editing={treeEditing(inline)}
          {...(selection && { selection })}
          jsonMode={tab.jsonMode}
        />
      );
    case 'table':
      return (
        <TableView
          documents={documents}
          firstNumber={firstNumber}
          sort={tab.sort}
          onSort={onSort}
          editing={tableEditing(inline)}
          {...(selection && { selection })}
          jsonMode={tab.jsonMode}
          memoryKey={memoryKey}
          {...(tab.hiddenColumns && { hiddenColumns: tab.hiddenColumns })}
        />
      );
    case 'json':
      return (
        <JsonView
          documents={documents}
          firstNumber={firstNumber}
          mode={tab.jsonMode}
          memoryKey={memoryKey}
          actions={(index, path) => inline.actionsFor({ index, path }, { inline: false })}
        />
      );
  }
}

/** The tab's collection and every collection its results read, each as a target. */
function readTargets(tab: CollectionTab): CollectionTab[] {
  const names = new Set([tab.collection, ...tab.results.map((view) => view.collection)]);
  return [...names].map((collection) =>
    collection === tab.collection ? tab : { ...tab, collection },
  );
}

/**
 * The results of a script run, one tab each, named by its query (the whole
 * query shows on hover). Every query runs at once; each tab shows how many
 * documents its first page holds, or that it failed. Tabs close down to one.
 */
function ResultTabs({
  tab,
  onSelect,
  onClose,
}: {
  tab: CollectionTab;
  onSelect: (index: number) => void;
  onClose: (index: number) => void;
}) {
  const pages = useResultPages(tab);
  const scripts = useScriptResults(tab);
  const aggregates = useAggregatePages(tab);
  const streams = useWatchStreams((state) => state.streams);
  return (
    <div
      role="tablist"
      aria-label={t('query.results')}
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-4 pt-1.5"
    >
      {tab.results.map((view, index) => {
        const stream = view.run === 'watch' ? streams[streamKey(tab, view, index)] : undefined;
        const result =
          view.run === 'watch' || view.run === 'write'
            ? undefined
            : { find: pages, aggregate: aggregates, script: scripts }[view.run][index];
        const paged = view.run === 'find' ? pages[index] : aggregates[index];
        const size =
          view.run === 'watch'
            ? stream && stream.status !== 'opening' && { count: stream.events.length, more: false }
            : view.run === 'script'
              ? scripts[index]?.data && scriptResultSize(scripts[index].data)
              : paged?.data && {
                  count: paged.data.documents.length,
                  more: paged.data.hasMore,
                };
        const status =
          result?.isError || stream?.status === 'failed'
            ? '!'
            : view.run === 'write'
              ? '✓'
              : size
                ? formatCount(size.count) + (size.more ? '+' : '')
                : '…';
        const selected = index === tab.activeResult;
        return (
          <div
            key={`${index}-${view.text}`}
            role="presentation"
            className={cn(
              'flex shrink-0 items-center rounded-t border border-b-0 text-xs',
              selected ? 'border-border bg-surface' : 'border-transparent',
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              title={view.text}
              onClick={() => onSelect(index)}
              className={cn(
                'flex items-center gap-1.5 px-2 py-1 font-mono whitespace-nowrap focus-visible:outline-2 focus-visible:outline-focus',
                selected ? 'font-semibold text-text' : 'text-muted hover:text-text',
              )}
            >
              <span data-testid="result-label">{view.label}</span>
              <span
                className={cn('font-sans tabular-nums', result?.isError && 'text-danger')}
                data-testid="result-status"
              >
                {status}
              </span>
            </button>
            {tab.results.length > 1 && (
              <button
                type="button"
                aria-label={t('query.closeResult', { label: view.label })}
                onClick={() => onClose(index)}
                className="mr-1 rounded px-1 text-muted hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-focus"
              >
                ×
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function RangeText({
  tab,
  page,
  total,
  estimated,
}: {
  tab: CollectionTab;
  page: DocumentPage | undefined;
  total: number | null;
  estimated: boolean;
}) {
  if (!page) return <span className="min-w-24 text-sm text-muted">…</span>;
  const { from, to } = shownRange(tab, page.documents.length);
  const params = { from: formatCount(from), to: formatCount(to) };
  const text =
    total === null
      ? t('page.range', params)
      : t(estimated ? 'page.rangeOfEstimated' : 'page.rangeOf', {
          ...params,
          total: formatCount(total),
        });
  return (
    <span
      aria-live="polite"
      className="min-w-24 text-center text-sm tabular-nums"
      data-testid="page-range"
    >
      {text}
    </span>
  );
}

function SortChip({ sort, onClear }: { sort: Sort; onClear: () => void }) {
  const fields = sort.length === 0 ? [['_id', 1] as const] : sort;
  const text = fields
    .map(([field, direction]) => `${field} ${direction === 1 ? '↑' : '↓'}`)
    .join(', ');
  return (
    <span className="flex items-center gap-1 rounded-full border border-border px-2.5 py-0.5 text-xs">
      <span className="text-muted">{t('page.sortedBy')}</span>
      <span data-testid="sort-chip">{text}</span>
      {sort.length > 0 && (
        <button
          type="button"
          aria-label={t('page.clearSort')}
          onClick={onClear}
          className="ml-1 rounded px-1 text-muted hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-focus"
        >
          ×
        </button>
      )}
    </span>
  );
}
