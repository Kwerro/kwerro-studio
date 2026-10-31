// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from 'react';
import type { QuerySyntaxError } from '@burrowly/core';
import { cn } from '@burrowly/ui';
import { loadMonaco } from './monaco-loader';

type Monaco = Awaited<ReturnType<typeof loadMonaco>>['monaco'];
type Editor = ReturnType<Monaco['editor']['create']>;

const LINE_HEIGHT = 20;
const PADDING = 6;

export interface QueryEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Ctrl/Cmd+Enter. */
  onRun: () => void;
  /** Read by screen readers; also names the editor for tests. */
  label: string;
  placeholder: string;
  /** A syntax error to underline, with the message to show on hover. */
  error?: { error: QuerySyntaxError; message: string } | undefined;
  /** Lines shown before the editor scrolls. */
  maxLines?: number;
  className?: string;
}

/**
 * One Monaco editor for a part of a query. Grows with its content up to
 * `maxLines`. Until Monaco has loaded, the text shows in a plain box of the
 * same size. Tab moves focus on, as in any form field.
 */
export function QueryEditor({
  value,
  onChange,
  onRun,
  label,
  placeholder,
  error,
  maxLines = 8,
  className,
}: QueryEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<{ monaco: Monaco; editor: Editor } | null>(null);
  const [ready, setReady] = useState(false);
  const [lines, setLines] = useState(1);
  // Callbacks change on every render; the editor reads the latest through refs.
  const latest = useRef({ onChange, onRun, value });
  useEffect(() => {
    latest.current = { onChange, onRun, value };
  });

  useEffect(() => {
    let disposed = false;
    let cleanup = () => undefined as void;
    void loadMonaco().then(({ monaco, QUERY_LANGUAGE }) => {
      if (disposed || !host.current) return;
      const model = monaco.editor.createModel(latest.current.value, QUERY_LANGUAGE);
      const editor = monaco.editor.create(host.current, {
        model,
        ariaLabel: label,
        placeholder,
        automaticLayout: true,
        tabFocusMode: true,
        fixedOverflowWidgets: true,
        minimap: { enabled: false },
        lineNumbers: 'off',
        glyphMargin: false,
        folding: false,
        lineDecorationsWidth: 6,
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        renderLineHighlight: 'none',
        scrollBeyondLastLine: false,
        wordWrap: 'on',
        stickyScroll: { enabled: false },
        fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--bw-font-mono'),
        fontSize: 13,
        lineHeight: LINE_HEIGHT,
        padding: { top: PADDING / 2, bottom: PADDING / 2 },
        scrollbar: { vertical: 'auto', horizontal: 'hidden', alwaysConsumeMouseWheel: false },
        contextmenu: true,
        // Field names come from the schema completion provider, not from words in the text.
        wordBasedSuggestions: 'off',
      });
      // addAction, not addCommand: commands are global and would run in the last editor made.
      editor.addAction({
        id: 'burrowly.runQuery',
        label: 'Run query',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
        run: () => latest.current.onRun(),
      });
      const changes = model.onDidChangeContent(() => {
        const text = model.getValue();
        if (text !== latest.current.value) latest.current.onChange(text);
        setLines(model.getLineCount());
      });
      editorRef.current = { monaco, editor };
      setLines(model.getLineCount());
      setReady(true);
      cleanup = () => {
        changes.dispose();
        editor.dispose();
        model.dispose();
      };
    });
    return () => {
      disposed = true;
      editorRef.current = null;
      cleanup();
    };
    // The editor is made once; label and placeholder are fixed for its life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Text set from outside (a header click writes the sort) replaces the content, keeping undo.
  useEffect(() => {
    const current = editorRef.current;
    const model = current?.editor.getModel();
    if (!current || !model || model.getValue() === value) return;
    current.editor.executeEdits('burrowly', [{ range: model.getFullModelRange(), text: value }]);
    current.editor.pushUndoStop();
  }, [value, ready]);

  useEffect(() => {
    const current = editorRef.current;
    const model = current?.editor.getModel();
    if (!current || !model) return;
    const { monaco } = current;
    if (!error) {
      monaco.editor.setModelMarkers(model, 'burrowly', []);
      return;
    }
    const { offset, length } = error.error;
    const start = model.getPositionAt(offset);
    const end = model.getPositionAt(offset + Math.max(length, 1));
    monaco.editor.setModelMarkers(model, 'burrowly', [
      {
        severity: monaco.MarkerSeverity.Error,
        message: error.message,
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn:
          end.lineNumber === start.lineNumber && end.column === start.column
            ? end.column + 1
            : end.column,
      },
    ]);
  }, [error, ready, value]);

  const height = Math.min(Math.max(lines, 1), maxLines) * LINE_HEIGHT + PADDING;
  return (
    <div
      className={cn(
        'relative min-w-0 rounded-md border bg-surface focus-within:outline-2 focus-within:outline-focus',
        error ? 'border-danger' : 'border-border',
        className,
      )}
      style={{ height }}
      data-query-editor={label}
    >
      <div ref={host} className="absolute inset-0 overflow-hidden rounded-md" />
      {!ready && (
        <div
          className="absolute inset-0 overflow-hidden px-2 py-0.5 font-mono text-[13px] leading-5 whitespace-pre-wrap text-muted"
          aria-hidden
        >
          {value || placeholder}
        </div>
      )}
    </div>
  );
}
