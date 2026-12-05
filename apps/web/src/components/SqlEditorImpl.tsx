import { useEffect, useRef, useState } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import { clearModelSnapshot, monaco, setModelSnapshot, setupMonaco, SQL_LANGUAGE_ID, THEME_DARK, THEME_LIGHT } from "@/lib/monaco";
import { useTheme } from "@/lib/theme";
import { Spinner } from "./Feedback";
import type { SqlEditorProps } from "./SqlEditor";

setupMonaco();

// Editor colours (warm light / dark, orange accents) are defined once in setupMonaco().

type StandaloneEditor = Parameters<OnMount>[0];

const MARKER_OWNER = "queryflow";

const SEVERITY = {
  error: monaco.MarkerSeverity.Error,
  warning: monaco.MarkerSeverity.Warning,
  info: monaco.MarkerSeverity.Info,
} as const;

export default function SqlEditorImpl({ value, onChange, readOnly = false, snapshot, markers, onRun, onFormat, editorRef, ariaLabel = "SQL editor" }: SqlEditorProps) {
  const { theme } = useTheme();
  const [editor, setEditor] = useState<StandaloneEditor | null>(null);

  // Latest callbacks, so editor actions registered once never call stale closures.
  const onRunRef = useRef(onRun);
  onRunRef.current = onRun;
  const onFormatRef = useRef(onFormat);
  onFormatRef.current = onFormat;

  const handleMount: OnMount = (instance) => {
    instance.addAction({
      id: "queryflow.run",
      label: "QueryFlow: Run query",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
      contextMenuGroupId: "navigation",
      contextMenuOrder: 1,
      run: (ed) => {
        const handler = onRunRef.current;
        if (!handler) return;
        const model = ed.getModel();
        const selection = ed.getSelection();
        const selected = model && selection && !selection.isEmpty() ? model.getValueInRange(selection) : "";
        handler(selected.trim() ? selected : ed.getValue());
      },
    });
    instance.addAction({
      id: "queryflow.format",
      label: "QueryFlow: Format SQL",
      keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
      contextMenuGroupId: "1_modification",
      contextMenuOrder: 1,
      run: () => {
        onFormatRef.current?.();
      },
    });
    setEditor(instance);
  };

  // Imperative handle for feature code (SchemaTree click-to-insert, Run button).
  useEffect(() => {
    if (!editorRef) return;
    if (!editor) {
      editorRef.current = null;
      return;
    }
    editorRef.current = {
      insertText(text: string) {
        const selection = editor.getSelection();
        if (selection) {
          editor.executeEdits("queryflow.insert", [{ range: selection, text, forceMoveMarkers: true }]);
        }
        editor.focus();
      },
      getSelectionOrValue() {
        const model = editor.getModel();
        const selection = editor.getSelection();
        const selected = model && selection && !selection.isEmpty() ? model.getValueInRange(selection) : "";
        return selected.trim() ? selected : editor.getValue();
      },
      focus() {
        editor.focus();
      },
    };
    return () => {
      editorRef.current = null;
    };
  }, [editor, editorRef]);

  // Schema for autocomplete, tracked per model.
  useEffect(() => {
    const model = editor?.getModel();
    if (!model) return;
    setModelSnapshot(model, snapshot);
    return () => clearModelSnapshot(model);
  }, [editor, snapshot]);

  // Validation markers (squiggles) from the server's policy result.
  useEffect(() => {
    const model = editor?.getModel();
    if (!model) return;
    const lineCount = model.getLineCount();
    monaco.editor.setModelMarkers(
      model,
      MARKER_OWNER,
      (markers ?? []).map((marker) => {
        const startLine = Math.min(Math.max(1, marker.line), lineCount);
        const startColumn = Math.max(1, marker.column);
        const endLine = Math.min(Math.max(startLine, marker.endLine ?? startLine), lineCount);
        const wordEnd = model.getWordAtPosition({ lineNumber: startLine, column: startColumn })?.endColumn;
        const endColumn = marker.endColumn ?? (endLine === startLine ? (wordEnd ?? model.getLineMaxColumn(startLine)) : model.getLineMaxColumn(endLine));
        return {
          startLineNumber: startLine,
          startColumn,
          endLineNumber: endLine,
          endColumn: Math.max(endColumn, startColumn + 1),
          message: marker.message,
          severity: SEVERITY[marker.severity] ?? monaco.MarkerSeverity.Error,
          source: "QueryFlow checks",
        };
      }),
    );
  }, [editor, markers, value]);

  useEffect(() => {
    return () => {
      const model = editor?.getModel();
      if (model) monaco.editor.setModelMarkers(model, MARKER_OWNER, []);
    };
  }, [editor]);

  return (
    <Editor
      height="100%"
      language={SQL_LANGUAGE_ID}
      theme={theme === "dark" ? THEME_DARK : THEME_LIGHT}
      value={value}
      onChange={(next) => onChange?.(next ?? "")}
      onMount={handleMount}
      loading={<Spinner label="Loading editor…" />}
      options={{
        readOnly,
        domReadOnly: readOnly,
        ariaLabel,
        minimap: { enabled: false },
        fontSize: 13,
        lineHeight: 20,
        fontFamily: "'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        tabSize: 2,
        insertSpaces: true,
        wordWrap: "on",
        automaticLayout: true,
        scrollBeyondLastLine: false,
        renderLineHighlight: readOnly ? "none" : "line",
        fixedOverflowWidgets: true,
        padding: { top: 10, bottom: 10 },
        lineNumbersMinChars: 3,
        folding: false,
        contextmenu: true,
        quickSuggestions: { other: true, comments: false, strings: false },
        suggestOnTriggerCharacters: true,
        wordBasedSuggestions: "off",
        scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
        overviewRulerLanes: 0,
      }}
    />
  );
}
