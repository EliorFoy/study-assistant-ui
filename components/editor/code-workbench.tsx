"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import Editor, { type OnMount } from "@monaco-editor/react";
import {
  CircleHelp,
  Loader2,
  MessageSquarePlus,
  Save,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { editor as MonacoEditor } from "monaco-editor";

export type OpenEditorFile = {
  path: string;
  content: string;
  language: string;
  dirty?: boolean;
};

export type CodeSelectionPayload = {
  path: string;
  language: string;
  startLine: number;
  endLine: number;
  content: string;
  prompt?: string;
};

export type CodeLocation = {
  id: string;
  path: string;
  line: number;
  endLine?: number;
  column?: number;
};

export type EditorDiagnostic = {
  path: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  message: string;
  severity: "error" | "warning" | "info" | "hint";
};

type SelectionState = {
  startLine: number;
  endLine: number;
  content: string;
  top: number;
  left: number;
};

export function CodeWorkbench({
  files,
  activePath,
  onSelectFile,
  onChangeContent,
  onCloseFile,
  onSaveFile,
  saving = false,
  onAskSelection,
  revealLocation,
  onDiagnosticsChange,
}: {
  files: OpenEditorFile[];
  activePath?: string;
  onSelectFile: (path: string) => void;
  onChangeContent: (path: string, content: string) => void;
  onCloseFile: (path: string) => void;
  onSaveFile: (path: string, content?: string) => void;
  saving?: boolean;
  onAskSelection: (payload: CodeSelectionPayload) => void;
  revealLocation?: CodeLocation | null;
  onDiagnosticsChange?: (diagnostics: EditorDiagnostic[]) => void;
}) {
  const active = files.find((file) => file.path === activePath) ?? files[0];
  const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof import("monaco-editor") | null>(null);
  const markerSubscriptionRef = useRef<{ dispose: () => void } | null>(null);
  const [selection, setSelection] = useState<SelectionState | null>(null);

  const collectDiagnostics = useCallback(() => {
    const monaco = monacoRef.current;
    if (!monaco || !onDiagnosticsChange) return;
    const severity = (value: number): EditorDiagnostic["severity"] => {
      if (value === monaco.MarkerSeverity.Error) return "error";
      if (value === monaco.MarkerSeverity.Warning) return "warning";
      if (value === monaco.MarkerSeverity.Info) return "info";
      return "hint";
    };
    onDiagnosticsChange(
      monaco.editor.getModelMarkers({}).map((marker) => ({
        path: decodeURIComponent(marker.resource.path.replace(/^\//, "")),
        line: marker.startLineNumber,
        column: marker.startColumn,
        endLine: marker.endLineNumber,
        endColumn: marker.endColumn,
        message: marker.message,
        severity: severity(marker.severity),
      })),
    );
  }, [onDiagnosticsChange]);

  const reveal = useCallback((location: CodeLocation | null | undefined) => {
    const editor = editorRef.current;
    if (!editor || !location || active?.path !== location.path) return;
    const startLineNumber = Math.max(1, location.line);
    const endLineNumber = Math.max(startLineNumber, location.endLine ?? startLineNumber);
    const startColumn = Math.max(1, location.column ?? 1);
    editor.setSelection({
      startLineNumber,
      startColumn,
      endLineNumber,
      endColumn: endLineNumber === startLineNumber ? startColumn : 1,
    });
    editor.revealLineInCenter(startLineNumber);
    editor.focus();
  }, [active?.path]);

  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    monaco.languages.typescript.typescriptDefaults.setEagerModelSync(true);
    monaco.languages.typescript.javascriptDefaults.setEagerModelSync(true);
    monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
    });
    monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
    });
    markerSubscriptionRef.current?.dispose();
    markerSubscriptionRef.current = monaco.editor.onDidChangeMarkers(collectDiagnostics);
    collectDiagnostics();
    editor.addAction({
      id: "study-assistant-save-file",
      label: "保存文件",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => {
        const model = editor.getModel();
        if (active && model) onSaveFile(active.path, model.getValue());
      },
    });
    editor.onDidChangeCursorSelection(() => {
      const sel = editor.getSelection();
      const model = editor.getModel();
      if (!sel || !model || sel.isEmpty()) {
        setSelection(null);
        return;
      }
      const content = model.getValueInRange(sel);
      if (!content.trim()) {
        setSelection(null);
        return;
      }
      const start = sel.getStartPosition();
      const end = sel.getEndPosition();
      const coords = editor.getScrolledVisiblePosition(start);
      setSelection({
        startLine: start.lineNumber,
        endLine: end.lineNumber,
        content,
        top: (coords?.top ?? 24) + 28,
        left: Math.min((coords?.left ?? 24) + 24, 360),
      });
    });
    requestAnimationFrame(() => reveal(revealLocation));
  };

  useEffect(() => {
    setSelection(null);
  }, [active?.path]);

  useEffect(() => {
    reveal(revealLocation);
  }, [reveal, revealLocation]);

  useEffect(() => () => {
    markerSubscriptionRef.current?.dispose();
    markerSubscriptionRef.current = null;
  }, []);

  const handleSelectionAction = (prompt?: string) => {
    if (!active || !selection) return;
    onAskSelection({
      path: active.path,
      language: active.language,
      startLine: selection.startLine,
      endLine: selection.endLine,
      content: selection.content,
      prompt,
    });
    setSelection(null);
  };

  const empty = files.length === 0;

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-white">
      <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-200/80 bg-slate-50/80 px-1.5 py-1">
        {files.map((file) => {
          const isActive = file.path === active?.path;
          return (
            <div
              key={file.path}
              className={cn(
                "group flex max-w-[14rem] items-center gap-1 rounded-md border px-2 py-1 text-xs",
                isActive
                  ? "border-blue-200 bg-white text-slate-900 shadow-sm"
                  : "border-transparent text-slate-500 hover:bg-white/80",
              )}
            >
              <button
                type="button"
                className="min-w-0 truncate text-left"
                onClick={() => onSelectFile(file.path)}
                title={file.path}
              >
                {file.dirty ? "•" : ""}
                {file.path.split("/").pop()}
              </button>
              <button
                type="button"
                className="rounded p-0.5 text-slate-400 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-slate-100 hover:text-slate-700"
                onClick={() => onCloseFile(file.path)}
                aria-label={`关闭 ${file.path}`}
              >
                <X className="size-3" />
              </button>
            </div>
          );
        })}
        <div className="ml-auto flex items-center gap-1 px-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 rounded-md px-2 text-xs text-slate-600"
            disabled={!active || saving}
            onClick={() => {
              const model = editorRef.current?.getModel();
              if (active && model) onSaveFile(active.path, model.getValue());
            }}
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            保存
          </Button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        {empty || !active ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-slate-500">
            <Sparkles className="size-8 text-blue-500" />
            <div className="text-sm font-medium text-slate-700">打开一个文件开始代码学习</div>
            <div className="max-w-sm text-xs leading-5 text-slate-500">
              在左侧文件树选择文件。选中代码可加入主聊天输入框自行提问；需要快速理解时点「解释」会直接发送。            </div>
          </div>
        ) : (
          <>
            <Editor
              key={active.path}
              height="100%"
              language={active.language}
              value={active.content}
              theme="vs"
              path={active.path}
              onMount={handleMount}
              onChange={(value) => onChangeContent(active.path, value ?? "")}
              options={{
                fontSize: 13,
                minimap: { enabled: false },
                glyphMargin: true,
                smoothScrolling: true,
                scrollBeyondLastLine: false,
                automaticLayout: true,
                wordWrap: "on",
                tabSize: 2,
                quickSuggestions: true,
                suggestOnTriggerCharacters: true,
                                padding: { top: 12, bottom: 12 },
              }}
            />
            {selection && (
              <div
                className="absolute z-20 flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-lg shadow-slate-900/10 backdrop-blur"
                style={{ top: Math.max(8, selection.top), left: Math.max(8, selection.left) }}
              >
                <Button type="button" size="sm" className="h-7 rounded-md px-2 text-xs" onClick={() => handleSelectionAction()}>
                  <MessageSquarePlus className="size-3.5" /> 添加到主聊天
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 rounded-md px-2 text-xs"
                  onClick={() => handleSelectionAction("请解释这段代码的作用，以及它在当前项目中的角色。")}
                >
                  <CircleHelp className="size-3.5" /> 解释
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      {active && (
        <div className="flex items-center justify-between border-t border-slate-200/80 bg-slate-50/70 px-3 py-1 text-[11px] text-slate-500">
          <span className="truncate">{active.path}</span>
          <span>{active.language}{active.dirty ? " · 未保存" : ""}</span>
        </div>
      )}
    </div>
  );
}
