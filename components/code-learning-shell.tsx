"use client";

import {
  CodeWorkbench,
  type CodeLocation,
  type CodeSelectionPayload,
  type EditorDiagnostic,
  type OpenEditorFile,
} from "@/components/editor/code-workbench";
import { FileTree, type WorkspaceEntry } from "@/components/file-tree";
import { LearningTerminal } from "@/components/terminal/learning-terminal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { cn } from "@/lib/utils";
import {
  AlertCircle,
  AlertTriangle,
  Code2,
  FolderOpen,
  Info,
  Loader2,
  MessageSquareText,
  TerminalSquare,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type WorkspaceInfo = {
  bound: boolean;
  root: string | null;
  updatedAt: string | null;
};

function rootLabel(root: string | null | undefined) {
  if (!root) return "未绑定工作区";
  const parts = root.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || root;
}

function diagnosticIcon(severity: EditorDiagnostic["severity"]) {
  if (severity === "error") return AlertCircle;
  if (severity === "warning") return AlertTriangle;
  return Info;
}

export function CodeLearningShell({
  chat,
  onAskCode,
  onAddWorkspaceContext,
  openRequest,
  className,
}: {
  chat: ReactNode;
  onAskCode: (payload: CodeSelectionPayload & { prompt?: string }) => void;
  onAddWorkspaceContext: (content: string) => void;
  openRequest?: CodeLocation | null;
  className?: string;
}) {
  const [workspace, setWorkspace] = useState<WorkspaceInfo>({
    bound: false,
    root: null,
    updatedAt: null,
  });
  const [rootInput, setRootInput] = useState("");
  const [binding, setBinding] = useState(false);
  const [bindError, setBindError] = useState<string | null>(null);
  const [files, setFiles] = useState<OpenEditorFile[]>([]);
  const filesRef = useRef<OpenEditorFile[]>([]);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);
  const [activePath, setActivePath] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const [treeKey, setTreeKey] = useState(0);
  const [bottomPanel, setBottomPanel] = useState<"terminal" | "problems" | null>(
    null,
  );
  const [diagnostics, setDiagnostics] = useState<EditorDiagnostic[]>([]);
  const [revealLocation, setRevealLocation] = useState<CodeLocation | null>(
    null,
  );
  const [infoLoading, setInfoLoading] = useState(true);

  const refreshWorkspace = useCallback(async () => {
    setInfoLoading(true);
    try {
      const res = await fetch("/api/workspace?action=info");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "读取工作区失败");
      const next = {
        bound: Boolean(data.bound),
        root: (data.root as string | null) ?? null,
        updatedAt: (data.updatedAt as string | null) ?? null,
      };
      setWorkspace(next);
      if (next.root) setRootInput(String(next.root));
      return next;
    } finally {
      setInfoLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshWorkspace().catch((error) => {
      setBindError(error instanceof Error ? error.message : String(error));
    });
  }, [refreshWorkspace]);

  const bindWorkspace = async () => {
    setBinding(true);
    setBindError(null);
    try {
      const res = await fetch("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "bind", root: rootInput.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "绑定失败");
      await refreshWorkspace();
      setFiles([]);
      setActivePath(undefined);
      setRevealLocation(null);
      setTreeKey((value) => value + 1);
    } catch (error) {
      setBindError(error instanceof Error ? error.message : String(error));
    } finally {
      setBinding(false);
    }
  };

  const openFile = useCallback(async (path: string) => {
    setActivePath(path);
    if (filesRef.current.some((file) => file.path === path)) return;

    const res = await fetch(
      `/api/workspace?action=read&path=${encodeURIComponent(path)}`,
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `打开文件失败 (${res.status})`);
    const next: OpenEditorFile = {
      path: data.path || path,
      content: typeof data.content === "string" ? data.content : "",
      language: data.language || "plaintext",
      dirty: false,
    };
    setFiles((prev) => {
      if (prev.some((file) => file.path === next.path)) return prev;
      return [...prev, next];
    });
    setActivePath(next.path);
  }, []);

  useEffect(() => {
    if (!openRequest) return;
    void openFile(openRequest.path)
      .then(() => {
        setTimeout(() => setRevealLocation(openRequest), 0);
      })
      .catch((error) => {
        setBindError(error instanceof Error ? error.message : String(error));
      });
  }, [openFile, openRequest]);

  const saveFile = async (path: string, contentOverride?: string) => {
    const file = files.find((item) => item.path === path);
    if (!file) return;
    const content = contentOverride ?? file.content;
    setSaving(true);
    try {
      const res = await fetch("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          path,
          content,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "保存失败");
      const verifyRes = await fetch(
        `/api/workspace?action=read&path=${encodeURIComponent(path)}`,
      );
      const verify = await verifyRes.json().catch(() => ({}));
      if (!verifyRes.ok || verify.content !== content) {
        throw new Error("保存请求已返回，但从磁盘回读内容不一致");
      }
      setFiles((prev) =>
        prev.map((item) =>
          item.path === path ? { ...item, content, dirty: false } : item,
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const createFile = async (path: string) => {
    const res = await fetch("/api/workspace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create-file", path }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "新建文件失败");
    setTreeKey((value) => value + 1);
    await openFile(path);
  };

  const createDirectory = async (path: string) => {
    const res = await fetch("/api/workspace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mkdir", path }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "新建文件夹失败");
    setTreeKey((value) => value + 1);
  };

  const addWorkspaceEntryToChat = async (entry: WorkspaceEntry) => {
    if (entry.type === "file") {
      const res = await fetch(
        `/api/workspace?action=read&path=${encodeURIComponent(entry.path)}`,
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "读取文件失败");
      const content = [
        "```workspace-file",
        `file: ${data.path || entry.path}`,
        `language: ${data.language || "plaintext"}`,
        typeof data.content === "string" ? data.content : "",
        "```",
      ].join("\n");
      onAddWorkspaceContext(content);
      return;
    }

    const res = await fetch(
      `/api/workspace?action=list&path=${encodeURIComponent(entry.path)}`,
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "读取目录失败");
    const entries = Array.isArray(data.entries) ? data.entries as WorkspaceEntry[] : [];
    const listing = entries
      .map((item) => `${item.type === "directory" ? "[目录]" : "[文件]"} ${item.path}`)
      .join("\n");
    onAddWorkspaceContext(
      ["```workspace-directory", `directory: ${entry.path}`, listing || "（空目录）", "```"].join("\n"),
    );
  };

  const activeFile = useMemo(
    () => files.find((file) => file.path === activePath),
    [files, activePath],
  );

  return (
    <div
      className={cn(
        "flex h-full min-h-0 w-full flex-col overflow-hidden bg-slate-50",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200/80 bg-white px-3 py-2">
        <div className="flex items-center gap-1.5 text-sm font-medium text-slate-800">
          <Code2 className="size-4 text-blue-600" />
          代码学习
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Input
            value={rootInput}
            onChange={(event) => setRootInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && rootInput.trim()) {
                void bindWorkspace();
              }
            }}
            placeholder="工作区绝对路径，例如 F:\code\study-assistant-ui"
            className="h-8 min-w-[16rem] flex-1 text-xs"
          />
          <Button
            type="button"
            size="sm"
            className="h-8 rounded-md"
            disabled={binding || !rootInput.trim()}
            onClick={() => void bindWorkspace()}
          >
            {binding ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <FolderOpen className="size-3.5" />
            )}
            绑定项目
          </Button>
          <Button
            type="button"
            size="sm"
            variant={bottomPanel === "terminal" ? "secondary" : "ghost"}
            className="h-8 rounded-md"
            onClick={() =>
              setBottomPanel((value) =>
                value === "terminal" ? null : "terminal",
              )
            }
          >
            <TerminalSquare className="size-3.5" />
            终端
          </Button>
          <Button
            type="button"
            size="sm"
            variant={bottomPanel === "problems" ? "secondary" : "ghost"}
            className="h-8 rounded-md"
            onClick={() =>
              setBottomPanel((value) =>
                value === "problems" ? null : "problems",
              )
            }
          >
            <AlertCircle className="size-3.5" />
            问题 {diagnostics.length || ""}
          </Button>
        </div>
        <div className="text-[11px] text-slate-500">
          {infoLoading
            ? "读取工作区…"
            : workspace.bound
              ? `已绑定：${rootLabel(workspace.root)}`
              : "尚未绑定工作区"}
        </div>
      </div>
      {bindError && (
        <div className="border-b border-red-100 bg-red-50 px-3 py-1.5 text-xs text-red-600">
          {bindError}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden">
        <ResizablePanelGroup
          orientation="horizontal"
          className="h-full min-h-0"
        >
          <ResizablePanel
            defaultSize="20%"
            minSize="14%"
            maxSize="32%"
            className="min-h-0 min-w-0 bg-white"
          >
            <FileTree
              rootLabel={rootLabel(workspace.root)}
              activePath={activePath}
              refreshKey={treeKey}
              enabled={workspace.bound}
              onCreateFile={createFile}
              onCreateDirectory={createDirectory}
              onAddToChat={addWorkspaceEntryToChat}
              onOpenFile={(path, line, column) => {
                void openFile(path)
                  .then(() => {
                    if (line) {
                      setRevealLocation({
                        id: `search-${Date.now()}`,
                        path,
                        line,
                        column,
                      });
                    }
                  })
                  .catch((error) => {
                    setBindError(
                      error instanceof Error ? error.message : String(error),
                    );
                  });
              }}
            />
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize="50%" minSize="28%" className="min-h-0 min-w-0">
            <ResizablePanelGroup
              orientation="vertical"
              className="h-full min-h-0"
            >
              <ResizablePanel
                defaultSize={bottomPanel ? "70%" : "100%"}
                minSize="40%"
                className="min-h-0"
              >
                <CodeWorkbench
                  files={files}
                  activePath={activeFile?.path}
                  saving={saving}
                  onSelectFile={setActivePath}
                  onChangeContent={(path, content) => {
                    setFiles((prev) =>
                      prev.map((file) =>
                        file.path === path
                          ? { ...file, content, dirty: true }
                          : file,
                      ),
                    );
                  }}
                  onCloseFile={(path) => {
                    setFiles((prev) => {
                      const next = prev.filter((file) => file.path !== path);
                      if (activePath === path) setActivePath(next[0]?.path);
                      return next;
                    });
                  }}
                  onSaveFile={(path, content) => {
                    void saveFile(path, content).catch((error) => {
                      setBindError(
                        error instanceof Error ? error.message : String(error),
                      );
                    });
                  }}
                  onAskSelection={(payload) => onAskCode(payload)}
                  revealLocation={revealLocation}
                  onDiagnosticsChange={setDiagnostics}
                />
              </ResizablePanel>
              {bottomPanel && (
                <>
                  <ResizableHandle withHandle />
                  <ResizablePanel
                    defaultSize="30%"
                    minSize="16%"
                    className="min-h-0"
                  >
                    {bottomPanel === "terminal" ? (
                      <LearningTerminal disabled={!workspace.bound} />
                    ) : (
                      <div className="flex h-full min-h-0 flex-col bg-white">
                        <div className="flex items-center justify-between border-b border-slate-200/80 px-3 py-2 text-xs font-medium text-slate-600">
                          <span>问题面板</span>
                          <span className="text-[11px] text-slate-400">
                            {diagnostics.length} 个诊断
                          </span>
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                          {diagnostics.length === 0 ? (
                            <div className="px-2 py-3 text-xs text-slate-400">
                              当前没有诊断信息
                            </div>
                          ) : (
                            diagnostics.map((diagnostic, index) => {
                              const Icon = diagnosticIcon(diagnostic.severity);
                              return (
                                <button
                                  key={`${diagnostic.path}:${diagnostic.line}:${diagnostic.column}:${index}`}
                                  type="button"
                                  className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-slate-50"
                                  onClick={() => {
                                    void openFile(diagnostic.path)
                                      .then(() => {
                                        setRevealLocation({
                                          id: `diagnostic-${Date.now()}-${index}`,
                                          path: diagnostic.path,
                                          line: diagnostic.line,
                                          column: diagnostic.column,
                                        });
                                      })
                                      .catch((error) => {
                                        setBindError(
                                          error instanceof Error
                                            ? error.message
                                            : String(error),
                                        );
                                      });
                                  }}
                                >
                                  <Icon
                                    className={cn(
                                      "mt-0.5 size-3.5 shrink-0",
                                      diagnostic.severity === "error"
                                        ? "text-red-500"
                                        : diagnostic.severity === "warning"
                                          ? "text-amber-500"
                                          : "text-blue-500",
                                    )}
                                  />
                                  <span className="min-w-0 text-[11px] leading-4 text-slate-600">
                                    <span className="block truncate font-medium">
                                      {diagnostic.message}
                                    </span>
                                    <span className="block truncate text-slate-400">
                                      {diagnostic.path}:{diagnostic.line}:
                                      {diagnostic.column}
                                    </span>
                                  </span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )}
                  </ResizablePanel>
                </>
              )}
            </ResizablePanelGroup>
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel
            defaultSize="30%"
            minSize="22%"
            maxSize="45%"
            className="min-h-0 min-w-0 bg-white"
          >
            <div className="flex h-full min-h-0 flex-col">
              <div className="flex items-center gap-1.5 border-b border-slate-200/80 px-3 py-2 text-xs font-medium text-slate-600">
                <MessageSquareText className="size-3.5 text-blue-600" />
                学习对话
                <span className="font-normal text-slate-400">
                  选中代码 → 添加到主聊天自行提问；点「解释」直接发送
                </span>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">{chat}</div>
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </div>
  );
}
