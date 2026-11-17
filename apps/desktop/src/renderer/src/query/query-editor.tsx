// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from 'react';
import { cn } from '@burrowly/ui';
import { registerCompletionSource, type CompletionSource } from './completion-registry';
import { loadMonaco } from './monaco-loader';
import type { EditorProblem } from './query-state';

type Monaco = Awaited<ReturnType<typeof loadMonaco>>['monaco'];
type Editor = ReturnType<Monaco['editor']['create']>;

const LINE_HEIGHT = 20;
const PADDING = 6;
/** The box's border, top and bottom: inside the height set, so the text needs it on top. */
const BORDER = 2;

/** A range of the text, in UTF-16 code units: a selection, or a cursor when empty. */
export interface TextRange {
  start: number;
  end: number;
}

export interface QueryEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Ctrl/Cmd+Enter, with what is selected (or where the cursor is). */
  onRun: (selection: TextRange) => void;
  /** Ctrl/Cmd+Shift+Enter; without it the keys run like Ctrl/Cmd+Enter. */
  onRunAll?: () => void;
  /** Ctrl/Cmd+Shift+E, with what is selected (or where the cursor is): explain instead of run. */
  onExplain?: ((selection: TextRange) => void) | undefined;
  /**
   * Bound to Ctrl/Cmd+S when given at mount, e.g. to save a document being
   * edited. Gets the text as the editor holds it, which can be ahead of the
   * last `onChange` rendered.
   */
  onSave?: (text: string) => void;
  /** Called as the cursor or selection moves. */
  onSelectionChange?: (selection: TextRange) => void;
  /** Called when the editor gets focus. */
  onFocus?: () => void;
  /** What autocomplete offers in this editor; none without it. */
  completion?: CompletionSource | undefined;
  /** Read by screen readers; also names the editor for tests. */
  label: string;
  placeholder: string;
  /** Problems to underline, each with the message shown on hover. */
  problems?: EditorProblem[] | undefined;
  /** Moves the cursor to this offset and focuses the editor, once per new request. */
  cursor?: { offset: number } | undefined;
  /** Text to mark as what Ctrl/Cmd+Enter would run. */
  highlight?: TextRange | undefined;
  /** Lines shown at least, and at most before the editor scrolls. */
  minLines?: number;
  /** A height chosen by the user, in pixels, instead of growing with the text. */
  height?: number | null;
  maxLines?: number;
  lineNumbers?: boolean;
  /** Shows the text without letting it be changed; fixed for the editor's life. */
  readOnly?: boolean;
  /**
   * Ctrl/Cmd+F opens a search bar (with replace, unless read-only); fixed for the editor's
   * life. Off for one-line fields, where the bar has no room.
   */
  search?: boolean;
  /**
   * The field holds a JSON object: entered empty, it gets `{}` with the cursor
   * between the braces; left with just that, it is empty again.
   */
  autoBraces?: boolean;
  className?: string;
}

/**
 * One Monaco editor for a query or a part of one. Grows with its content
 * from `minLines` to `maxLines`. Until Monaco has loaded, the text shows in a
 * plain box of the same size. Tab moves focus on, as in any form field.
 */
/** The part of Monaco's find controller read here: whether its search bar is shown. */
interface FindState {
  readonly isRevealed: boolean;
  onFindReplaceStateChange(listener: () => void): { dispose(): void };
}
const FIND_CONTROLLER = 'editor.contrib.findController';

/** How many emitted texts are remembered while waiting to be rendered back. */
const MAX_PENDING_EMITS = 200;

export function QueryEditor({
  value,
  onChange,
  onRun,
  onRunAll,
  onExplain,
  onSave,
  onSelectionChange,
  onFocus,
  completion,
  label,
  placeholder,
  problems,
  highlight,
  cursor,
  minLines = 1,
  maxLines = 8,
  height: chosenHeight = null,
  lineNumbers = false,
  readOnly = false,
  search = false,
  autoBraces = false,
  className,
}: QueryEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<{ monaco: Monaco; editor: Editor } | null>(null);
  const decorations = useRef<{ set: (ranges: unknown[]) => void } | null>(null);
  const [ready, setReady] = useState(false);
  /**
   * Texts sent through onChange and not yet rendered back. Fast typing can
   * outrun rendering; an older text coming back must not undo newer keys.
   */
  const emitted = useRef<string[]>([]);
  const [lines, setLines] = useState(1);
  // Callbacks change on every render; the editor reads the latest through refs.
  const latest = useRef({
    onChange,
    onRun,
    onRunAll,
    onExplain,
    onSave,
    onSelectionChange,
    onFocus,
    completion,
    value,
    autoBraces,
  });
  useEffect(() => {
    latest.current = {
      onChange,
      onRun,
      onRunAll,
      onExplain,
      onSave,
      onSelectionChange,
      onFocus,
      completion,
      value,
      autoBraces,
    };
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
        readOnly,
        domReadOnly: readOnly,
        automaticLayout: true,
        tabFocusMode: true,
        fixedOverflowWidgets: true,
        minimap: { enabled: false },
        lineNumbers: lineNumbers ? 'on' : 'off',
        lineNumbersMinChars: 3,
        glyphMargin: false,
        folding: false,
        lineDecorationsWidth: lineNumbers ? 8 : 6,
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
        // Quoted keys and $type names complete too.
        quickSuggestions: { other: true, comments: false, strings: true },
        suggest: { showWords: false, preview: true },
      });
      const unregister = registerCompletionSource(
        model.uri.toString(),
        () => latest.current.completion,
      );
      const focus = editor.onDidFocusEditorText(() => latest.current.onFocus?.());
      // Braces put in on entering an empty field, taken out again if nothing was added.
      let braced = false;
      const braces = !readOnly
        ? [
            editor.onDidFocusEditorText(() => {
              if (!latest.current.autoBraces || model.getValue() !== '') return;
              braced = true;
              editor.executeEdits('burrowly.braces', [
                { range: model.getFullModelRange(), text: '{}' },
              ]);
              editor.setPosition({ lineNumber: 1, column: 2 });
            }),
            // The click that focused the field then puts the cursor where it landed: back inside.
            editor.onDidChangeCursorPosition(({ position, source }) => {
              if (!braced || source !== 'mouse' || model.getValue() !== '{}') return;
              if (position.column !== 2) editor.setPosition({ lineNumber: 1, column: 2 });
            }),
            editor.onDidBlurEditorText(() => {
              if (braced && model.getValue() === '{}') model.setValue('');
              braced = false;
            }),
          ]
        : [];
      const selection = (): TextRange => {
        const range = editor.getSelection();
        if (!range) return { start: 0, end: 0 };
        return {
          start: model.getOffsetAt(range.getStartPosition()),
          end: model.getOffsetAt(range.getEndPosition()),
        };
      };
      // addAction, not addCommand: commands are global and would run in the last editor made.
      editor.addAction({
        id: 'burrowly.runQuery',
        label: 'Run query',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
        run: () => latest.current.onRun(selection()),
      });
      editor.addAction({
        id: 'burrowly.runAll',
        label: 'Run all queries',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter],
        run: () => {
          const { onRunAll: runAll, onRun: runOne } = latest.current;
          if (runAll) runAll();
          else runOne(selection());
        },
      });
      editor.addAction({
        id: 'burrowly.explain',
        label: 'Explain query',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyE],
        run: () => latest.current.onExplain?.(selection()),
      });
      // While the search bar is open, Escape closes it and not the dialog around the editor.
      const element = host.current;
      const findState = editor
        .getContribution<{ dispose(): void; getState(): FindState }>(FIND_CONTROLLER)
        ?.getState();
      const searchBar = findState?.onFindReplaceStateChange(() => {
        element.dataset['claimsEscape'] = String(findState.isRevealed);
      });
      if (!search) {
        // The find feature is loaded for every editor; here its keys do nothing.
        editor.addAction({
          id: 'burrowly.noSearch',
          label: 'Search is off in this field',
          keybindings: [
            monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyF,
            monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyH,
            monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyF,
          ],
          run: () => undefined,
        });
      }
      if (latest.current.onSave) {
        editor.addAction({
          id: 'burrowly.save',
          label: 'Save',
          keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
          run: () => latest.current.onSave?.(model.getValue()),
        });
      }
      const changes = model.onDidChangeContent(() => {
        const text = model.getValue();
        if (text !== latest.current.value) {
          emitted.current.push(text);
          if (emitted.current.length > MAX_PENDING_EMITS) emitted.current.shift();
          latest.current.onChange(text);
        }
        setLines(model.getLineCount());
      });
      const moves = editor.onDidChangeCursorSelection(() =>
        latest.current.onSelectionChange?.(selection()),
      );
      const collection = editor.createDecorationsCollection();
      decorations.current = {
        set: (ranges) => collection.set(ranges as Parameters<typeof collection.set>[0]),
      };
      editorRef.current = { monaco, editor };
      setLines(model.getLineCount());
      setReady(true);
      cleanup = () => {
        searchBar?.dispose();
        unregister();
        focus.dispose();
        for (const listener of braces) listener.dispose();
        changes.dispose();
        moves.dispose();
        collection.clear();
        editor.dispose();
        model.dispose();
      };
    });
    return () => {
      disposed = true;
      editorRef.current = null;
      decorations.current = null;
      cleanup();
    };
    // The editor is made once; its label, placeholder and gutter are fixed for its life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Text set from outside (a header click writes the sort) replaces the content, keeping undo.
  useEffect(() => {
    const current = editorRef.current;
    const model = current?.editor.getModel();
    if (!current || !model) return;
    // A text this editor emitted itself, rendered after more typing: the model is newer.
    const own = emitted.current.indexOf(value);
    if (own !== -1) {
      emitted.current.splice(0, own + 1);
      return;
    }
    emitted.current = [];
    if (model.getValue() === value) return;
    current.editor.executeEdits('burrowly', [{ range: model.getFullModelRange(), text: value }]);
    current.editor.pushUndoStop();
  }, [value, ready]);

  // After the text effect above, so the offset is in the new text.
  useEffect(() => {
    const current = editorRef.current;
    const model = current?.editor.getModel();
    if (!current || !model || !cursor) return;
    const position = model.getPositionAt(cursor.offset);
    current.editor.setPosition(position);
    current.editor.revealPositionInCenterIfOutsideViewport(position);
    current.editor.focus();
  }, [cursor, ready]);

  useEffect(() => {
    const current = editorRef.current;
    const model = current?.editor.getModel();
    if (!current || !model) return;
    const { monaco } = current;
    monaco.editor.setModelMarkers(
      model,
      'burrowly',
      (problems ?? []).map(({ error, message, severity, tag }) => {
        const start = model.getPositionAt(error.offset);
        const end = model.getPositionAt(error.offset + Math.max(error.length, 1));
        const empty = end.lineNumber === start.lineNumber && end.column === start.column;
        return {
          severity:
            severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error,
          ...(tag && {
            tags: [
              tag === 'deprecated' ? monaco.MarkerTag.Deprecated : monaco.MarkerTag.Unnecessary,
            ],
          }),
          message,
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: end.lineNumber,
          endColumn: empty ? end.column + 1 : end.column,
        };
      }),
    );
  }, [problems, ready, value]);

  useEffect(() => {
    const current = editorRef.current;
    const model = current?.editor.getModel();
    if (!current || !model || !decorations.current) return;
    if (!highlight) {
      decorations.current.set([]);
      return;
    }
    const start = model.getPositionAt(highlight.start);
    const end = model.getPositionAt(highlight.end);
    decorations.current.set([
      {
        range: new current.monaco.Range(start.lineNumber, 1, end.lineNumber, 1),
        options: {
          isWholeLine: true,
          className: 'burrowly-run-span',
          linesDecorationsClassName: 'burrowly-run-gutter',
        },
      },
    ]);
  }, [highlight, ready, value]);

  const shown = Math.min(Math.max(lines, minLines), Math.max(maxLines, minLines));
  // Without the border the text would be 2 px taller than its box, and scroll by that much.
  const height = chosenHeight ?? shown * LINE_HEIGHT + PADDING + BORDER;
  const invalid = problems?.some((problem) => problem.severity !== 'warning') ?? false;
  return (
    <div
      className={cn(
        'relative min-w-0 rounded-md border bg-surface focus-within:outline-2 focus-within:outline-focus',
        invalid ? 'border-danger' : 'border-control-border',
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
