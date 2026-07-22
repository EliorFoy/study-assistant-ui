"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileIcon,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

export type WorkspaceEntry = {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
};

type SearchHit = {
  path: string;
  line: number;
  column: number;
  preview: string;
};

type ContextMenuState = {
  x: number;
  y: number;
  entry: WorkspaceEntry | null;
};

function iconForFile(name: string) {
  if (/\.(ts|tsx|js|jsx|py|rs|go|java|css|json|md)$/i.test(name)) {
    return FileCode2;
  }
  return FileIcon;
}

function TreeNode({
  entry,
  depth,
  activePath,
  onOpenFile,
  onContextMenu,
}: {
  entry: WorkspaceEntry;
  depth: number;
  activePath?: string;
  onOpenFile: (path: string, line?: number, column?: number) => void;
  onContextMenu: (event: React.MouseEvent, entry: WorkspaceEntry) => void;
}) {
  const [open, setOpen] = useState(depth < 1);
  const [children, setChildren] = useState<WorkspaceEntry[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isDir = entry.type === "directory";
  const active = activePath === entry.path;
  const FileGlyph = iconForFile(entry.name);

  const loadChildren = useCallback(async () => {
    if (!isDir) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/workspace?action=list&path=${encodeURIComponent(entry.path)}`,
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `读取目录失败 (${res.status})`);
      setChildren(Array.isArray(data.entries) ? data.entries : []);
      setLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setChildren([]);
      setLoaded(true);
    } finally {
      setLoading(false);
    }
  }, [entry.path, isDir]);

  useEffect(() => {
    if (open && isDir && !loaded && !loading) {
      void loadChildren();
    }
  }, [open, isDir, loaded, loading, loadChildren]);

  return (
    <div>
      <button
        type="button"
        className={cn(
          "flex w-full items-center gap-1 rounded-md px-1.5 py-1 text-left text-xs transition-colors",
          active
            ? "bg-blue-50 text-blue-700"
            : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
        )}
        style={{ paddingLeft: 8 + depth * 12 }}
        onClick={() => {
          if (isDir) setOpen((value) => !value);
          else onOpenFile(entry.path);
        }}
        onContextMenu={(event) => onContextMenu(event, entry)}
      >
        {isDir ? (
          open ? (
            <ChevronDown className="size-3.5 shrink-0 opacity-70" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 opacity-70" />
          )
        ) : (
          <span className="inline-block size-3.5 shrink-0" />
        )}
        {isDir ? (
          open ? (
            <FolderOpen className="size-3.5 shrink-0 text-amber-500" />
          ) : (
            <Folder className="size-3.5 shrink-0 text-amber-500" />
          )
        ) : (
          <FileGlyph className="size-3.5 shrink-0 text-slate-400" />
        )}
        <span className="min-w-0 truncate">{entry.name}</span>
      </button>
      {isDir && open && (
        <div>
          {loading && (
            <div
              className="flex items-center gap-1 px-2 py-1 text-[11px] text-slate-400"
              style={{ paddingLeft: 28 + depth * 12 }}
            >
              <Loader2 className="size-3 animate-spin" /> 加载中…
            </div>
          )}
          {error && (
            <div
              className="px-2 py-1 text-[11px] text-red-500"
              style={{ paddingLeft: 28 + depth * 12 }}
            >
              {error}
              <button
                type="button"
                className="ml-2 underline"
                onClick={() => {
                  setLoaded(false);
                  setChildren(null);
                  setError(null);
                }}
              >
                重试
              </button>
            </div>
          )}
          {children?.map((child) => (
            <TreeNode
              key={child.path}
              entry={child}
              depth={depth + 1}
              activePath={activePath}
              onOpenFile={onOpenFile}
              onContextMenu={onContextMenu}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function FileTree({
  rootLabel,
  activePath,
  onOpenFile,
  onCreateFile,
  onCreateDirectory,
  onAddToChat,
  refreshKey = 0,
  enabled = true,
}: {
  rootLabel?: string;
  activePath?: string;
  onOpenFile: (path: string, line?: number, column?: number) => void;
  onCreateFile: (path: string) => Promise<void>;
  onCreateDirectory: (path: string) => Promise<void>;
  onAddToChat: (entry: WorkspaceEntry) => Promise<void>;
  refreshKey?: number;
  enabled?: boolean;
}) {
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const reload = useCallback(async () => {
    if (!enabled) {
      setEntries([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/workspace?action=list&path=.");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `读取工作区失败 (${res.status})`);
      setEntries(Array.isArray(data.entries) ? data.entries : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
    };
  }, [contextMenu]);

  const parentPathFor = (entry: WorkspaceEntry | null) => {
    if (!entry) return ".";
    if (entry.type === "directory") return entry.path;
    const parts = entry.path.split("/");
    parts.pop();
    return parts.join("/") || ".";
  };

  const promptForName = async (kind: "file" | "directory") => {
    const target = contextMenu?.entry ?? null;
    const name = window.prompt(kind === "file" ? "新文件名称" : "新文件夹名称");
    if (!name?.trim()) return;
    const cleanName = name.trim().replace(/^[\/]+|[\/]+$/g, "");
    if (!cleanName || cleanName.includes("..") || /[<>:"|?*]/.test(cleanName)) {
      setError("名称包含非法字符");
      return;
    }
    const parent = parentPathFor(target);
    const path = parent === "." ? cleanName : `${parent}/${cleanName}`;
    setActionBusy(true);
    setError(null);
    try {
      if (kind === "file") await onCreateFile(path);
      else await onCreateDirectory(path);
      setContextMenu(null);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const addSelectedToChat = async () => {
    const entry = contextMenu?.entry;
    if (!entry) return;
    setActionBusy(true);
    setError(null);
    try {
      await onAddToChat(entry);
      setContextMenu(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const search = async () => {
    const value = query.trim();
    if (!value) {
      setSearchHits(null);
      return;
    }
    if (!enabled) {
      setError("请先绑定工作区");
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/workspace?action=search&query=${encodeURIComponent(value)}&maxResults=50`,
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `搜索失败 (${res.status})`);
      setSearchHits(Array.isArray(data.hits) ? data.hits : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSearchHits([]);
    } finally {
      setSearching(false);
    }
  };

  return (
    <div
      className="relative flex h-full min-h-0 flex-col bg-white"
      onContextMenu={(event) => {
        if (!enabled) return;
        if (event.target === event.currentTarget) {
          event.preventDefault();
          setContextMenu({ x: event.clientX, y: event.clientY, entry: null });
        }
      }}
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 px-3 py-2">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
            文件
          </div>
          <div className="truncate text-xs text-slate-600" title={rootLabel}>
            {rootLabel || "未绑定工作区"}
          </div>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-7 rounded-md text-slate-500"
          onClick={() => void reload()}
          disabled={!enabled || loading}
          title="刷新文件树"
          aria-label="刷新文件树"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
        </Button>
      </div>
      <div className="flex items-center gap-1 border-b border-slate-200/70 p-1.5">
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void search();
            if (event.key === "Escape") {
              setQuery("");
              setSearchHits(null);
            }
          }}
          disabled={!enabled}
          className="h-7 min-w-0 text-xs"
          placeholder="搜索项目文本"
          aria-label="搜索项目文本"
        />
        {searchHits !== null && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7 shrink-0 rounded-md"
            onClick={() => {
              setQuery("");
              setSearchHits(null);
            }}
            title="清除搜索"
          >
            <X className="size-3.5" />
          </Button>
        )}
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-7 shrink-0 rounded-md"
          disabled={!enabled || searching || !query.trim()}
          onClick={() => void search()}
          title="搜索"
        >
          {searching ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Search className="size-3.5" />
          )}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {!enabled && (
          <div className="px-2 py-3 text-xs leading-5 text-slate-400">
            尚未绑定工作区。请在上方输入项目绝对路径并点击「绑定项目」。
          </div>
        )}
        {enabled && error && (
          <div className="space-y-2 px-2 py-2 text-xs text-red-500">
            <div>{error}</div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 rounded-md"
              onClick={() => void reload()}
            >
              重试
            </Button>
          </div>
        )}
        {enabled && searchHits !== null ? (
          <div className="space-y-1">
            <div className="px-1.5 py-1 text-[11px] text-slate-400">
              {searchHits.length
                ? `${searchHits.length} 个结果`
                : "没有找到匹配内容"}
            </div>
            {searchHits.map((hit, index) => (
              <button
                key={`${hit.path}:${hit.line}:${hit.column}:${index}`}
                type="button"
                className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-blue-50"
                title={`${hit.path}:${hit.line}:${hit.column}`}
                onClick={() => onOpenFile(hit.path, hit.line, hit.column)}
              >
                <div className="truncate text-xs font-medium text-slate-700">
                  {hit.path}
                </div>
                <div className="truncate text-[11px] text-slate-400">
                  {hit.line}:{hit.column} · {hit.preview}
                </div>
              </button>
            ))}
          </div>
        ) : null}
        {enabled && searchHits === null && loading && (
          <div className="flex items-center gap-1.5 px-2 py-3 text-xs text-slate-400">
            <Loader2 className="size-3.5 animate-spin" /> 加载文件树…
          </div>
        )}
        {enabled &&
          searchHits === null &&
          !error &&
          !loading &&
          entries.length === 0 && (
            <div className="px-2 py-3 text-xs text-slate-400">
              空目录或尚未绑定工作区
            </div>
          )}
        {enabled &&
          searchHits === null &&
          entries.map((entry) => (
            <TreeNode
              key={entry.path}
              entry={entry}
              depth={0}
              activePath={activePath}
              onOpenFile={onOpenFile}
              onContextMenu={(event, selectedEntry) => {
                event.preventDefault();
                event.stopPropagation();
                setContextMenu({
                  x: event.clientX,
                  y: event.clientY,
                  entry: selectedEntry,
                });
              }}
            />
          ))}
      </div>

      {contextMenu && (
        <div
          role="menu"
          className="fixed z-[120] min-w-44 overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5 text-xs text-slate-700 shadow-xl"
          style={{ left: Math.min(contextMenu.x, window.innerWidth - 190), top: Math.min(contextMenu.y, window.innerHeight - 170) }}
          onClick={(event) => event.stopPropagation()}
        >
          {contextMenu.entry && (
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-blue-50 hover:text-blue-700"
              disabled={actionBusy}
              onClick={() => void addSelectedToChat()}
            >
              <MessageSquarePlus className="size-3.5" /> 添加到主聊天
            </button>
          )}
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-slate-100"
            disabled={actionBusy}
            onClick={() => void promptForName("file")}
          >
            <FilePlus2 className="size-3.5" /> 新建文件
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-slate-100"
            disabled={actionBusy}
            onClick={() => void promptForName("directory")}
          >
            <FolderPlus className="size-3.5" /> 新建文件夹
          </button>
        </div>
      )}
    </div>
  );
}
