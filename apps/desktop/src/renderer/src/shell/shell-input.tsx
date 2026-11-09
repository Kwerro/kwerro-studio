// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from 'react';
import { cn } from '@burrowly/ui';
import { loadMonaco } from '../query/monaco-loader';
import { isInputComplete } from './input-complete';
import { registerShellModel } from './shell-editor-providers';

type Monaco = Awaited<ReturnType<typeof loadMonaco>>['monaco'];
type Editor = ReturnType<Monaco['editor']['create']>;

const LINE_HEIGHT = 20;
const PADDING = 8;
const MIN_LINES = 1;
const MAX_LINES = 10;
/** How long typing pauses before the input's syntax is checked. */
const CHECK_DELAY_MS = 600;

export interface ShellInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Ctrl/Cmd+Enter, or Enter at the end of a complete input. */
  onRun: (code: string) => void;
  /** Up on the first line, or Down on the last: the history text to show, or null for none. */
  onHistory: (direction: 'older' | 'newer', current: string) => string | null;
  /** Read by screen readers; also names the editor for tests. */
  label: string;
  placeholder: string;
  /** Main's id for the shell, for completion and the syntax check; null until it starts. */
  shellId: string | null;
  /** The shell's database, which `db` names. */
  database: string;
}

/**
 * The shell's input: one Monaco editor that grows with its text. Enter at
 * the end of a complete input runs it, and starts a new line in an open one
 * (an unclosed bracket or string) or before more text; Shift+Enter always
 * starts a new line, Ctrl/Cmd+Enter always runs. Up and Down walk history from the first and last lines.
 * Focused when it appears.
 */
export function ShellInput({
  value,
  onChange,
  onRun,
  onHistory,
  label,
  placeholder,
  shellId,
  database,
}: ShellInputProps) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<{ monaco: Monaco; editor: Editor } | null>(null);
  const [ready, setReady] = useState(false);
  const [lines, setLines] = useState(1);
  /** The text this editor last sent, so it is not written back over newer typing. */
  const emitted = useRef<string | null>(null);
  // Callbacks change on every render; the editor reads the latest through refs.
  const latest = useRef({ onChange, onRun, onHistory, value, shellId, database });
  useEffect(() => {
    latest.current = { onChange, onRun, onHistory, value, shellId, database };
  });

  useEffect(() => {
    let disposed = false;
    let cleanup = () => undefined as void;
    void loadMonaco().then(({ monaco, SHELL_LANGUAGE }) => {
      if (disposed || !host.current) return;
      const model = monaco.editor.createModel(latest.current.value, SHELL_LANGUAGE);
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
        scrollbar: { vertical: 'hidden', horizontal: 'hidden', alwaysConsumeMouseWheel: false },
        contextmenu: true,
        wordBasedSuggestions: 'off',
        // Suggestions open after `.`, and with Ctrl+Space; not at every letter.
        quickSuggestions: false,
        suggestOnTriggerCharacters: true,
      });
      const unregister = registerShellModel(model.uri.toString(), {
        shellId: () => latest.current.shellId,
        database: () => latest.current.database,
      });
      const toEnd = () => {
        const end = model.getFullModelRange().getEndPosition();
        editor.setPosition(end);
        editor.revealPosition(end);
      };
      const setText = (text: string) => {
        editor.executeEdits('burrowly', [{ range: model.getFullModelRange(), text }]);
        editor.pushUndoStop();
        toEnd();
      };
      // addAction, not addCommand: commands are global and would run in the last editor made.
      editor.addAction({
        id: 'burrowly.shell.run',
        label: 'Run input',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
        run: () => latest.current.onRun(model.getValue()),
      });
      // Shift+Enter always starts a line.
      const keys = editor.onKeyDown((event) => {
        const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
        if (event.keyCode !== monaco.KeyCode.Enter || !plain || !event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        editor.trigger('keyboard', 'type', { text: '\n' });
      });
      // Enter, Up and Down are the suggestion list's own while it is open (Monaco knows
      // at once; its widget is marked visible only later), and the input's otherwise.
      const quiet = 'editorTextFocus && !suggestWidgetVisible';
      editor.addAction({
        id: 'burrowly.shell.enter',
        label: 'Run a complete input, or start a line',
        keybindings: [monaco.KeyCode.Enter],
        keybindingContext: quiet,
        run: () => {
          const text = model.getValue();
          // Brackets close as they are typed, so between `{` and `}` Enter starts a line.
          const position = editor.getPosition();
          const after = position ? text.slice(model.getOffsetAt(position)) : '';
          if (text.trim() !== '' && after.trim() === '' && isInputComplete(text)) {
            latest.current.onRun(text);
          } else {
            editor.trigger('keyboard', 'type', { text: '\n' });
          }
        },
      });
      /** Walks history from the first or last line; elsewhere the cursor moves as usual. */
      const walk = (direction: 'older' | 'newer'): void => {
        const selection = editor.getSelection();
        const line = selection?.getStartPosition().lineNumber;
        const edge = direction === 'older' ? 1 : model.getLineCount();
        const text =
          selection?.isEmpty() && line === edge
            ? latest.current.onHistory(direction, model.getValue())
            : null;
        if (text === null) {
          editor.trigger('keyboard', direction === 'older' ? 'cursorUp' : 'cursorDown', null);
          return;
        }
        emitted.current = text;
        setText(text);
      };
      editor.addAction({
        id: 'burrowly.shell.older',
        label: 'Older input',
        keybindings: [monaco.KeyCode.UpArrow],
        keybindingContext: `${quiet} && !parameterHintsVisible`,
        run: () => walk('older'),
      });
      editor.addAction({
        id: 'burrowly.shell.newer',
        label: 'Newer input',
        keybindings: [monaco.KeyCode.DownArrow],
        keybindingContext: `${quiet} && !parameterHintsVisible`,
        run: () => walk('newer'),
      });
      // Syntax errors, marked once typing pauses: the shell compiles the input and runs nothing.
      let check: ReturnType<typeof setTimeout> | undefined;
      const mark = (error?: { name: string; message: string; line?: number; column?: number }) => {
        if (!error?.line) {
          monaco.editor.setModelMarkers(model, 'burrowly-shell', []);
          return;
        }
        const line = Math.min(error.line, model.getLineCount());
        const column = Math.min(error.column ?? 1, model.getLineMaxColumn(line));
        monaco.editor.setModelMarkers(model, 'burrowly-shell', [
          {
            severity: monaco.MarkerSeverity.Error,
            message: `${error.name}: ${error.message}`,
            startLineNumber: line,
            startColumn: column,
            endLineNumber: line,
            endColumn: Math.max(column + 1, model.getLineMaxColumn(line)),
          },
        ]);
      };
      const scheduleCheck = () => {
        clearTimeout(check);
        mark();
        check = setTimeout(() => {
          const code = model.getValue();
          const id = latest.current.shellId;
          // An input still open (an unclosed bracket or string) is being typed, not wrong.
          if (!id || code.trim() === '' || !isInputComplete(code)) return;
          void window.burrowly.shell
            .globals({ shellId: id, code })
            .then(({ syntaxError }) => {
              if (!model.isDisposed() && model.getValue() === code) mark(syntaxError);
            })
            .catch(() => undefined);
        }, CHECK_DELAY_MS);
      };
      const changes = model.onDidChangeContent(() => {
        const text = model.getValue();
        scheduleCheck();
        setLines(model.getLineCount());
        if (text === latest.current.value) return;
        emitted.current = text;
        latest.current.onChange(text);
      });
      editorRef.current = { monaco, editor };
      setLines(model.getLineCount());
      setReady(true);
      editor.focus();
      toEnd();
      cleanup = () => {
        clearTimeout(check);
        unregister();
        keys.dispose();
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
    // The editor is made once; its label and placeholder are fixed for its life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Text set from outside (cleared after a run) replaces the content, keeping undo.
  useEffect(() => {
    const current = editorRef.current;
    const model = current?.editor.getModel();
    if (!current || !model) return;
    if (value === emitted.current || model.getValue() === value) return;
    emitted.current = null;
    current.editor.executeEdits('burrowly', [{ range: model.getFullModelRange(), text: value }]);
    current.editor.pushUndoStop();
    current.editor.setPosition(model.getFullModelRange().getEndPosition());
  }, [value, ready]);

  // A scrollbar only once the text is taller than the editor grows.
  useEffect(() => {
    editorRef.current?.editor.updateOptions({
      scrollbar: { vertical: lines > MAX_LINES ? 'auto' : 'hidden' },
    });
  }, [lines, ready]);

  const shown = Math.min(Math.max(lines, MIN_LINES), MAX_LINES);
  return (
    <div
      className={cn(
        'relative min-w-0 flex-1 rounded-md border border-control-border bg-surface',
        'focus-within:outline-2 focus-within:outline-focus',
      )}
      style={{ height: shown * LINE_HEIGHT + PADDING }}
      data-shell-input={label}
    >
      <div ref={host} className="absolute inset-0 overflow-hidden rounded-md" />
      {!ready && (
        <div
          className="absolute inset-0 overflow-hidden px-2 py-1 font-mono text-[13px] leading-5 whitespace-pre-wrap text-muted"
          aria-hidden
        >
          {value || placeholder}
        </div>
      )}
    </div>
  );
}
