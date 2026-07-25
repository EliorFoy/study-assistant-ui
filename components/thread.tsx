"use client";

import {
  ComposerAddAttachment,
  ComposerAttachments,
  UserMessageAttachments,
} from "@/components/attachment";
import { ThreadFollowupSuggestions } from "@/components/follow-up-suggestions";
import { MarkdownText } from "@/components/markdown-text";
import {
  Reasoning,
  ReasoningContent,
  ReasoningRoot,
  ReasoningText,
  ReasoningTrigger,
} from "@/components/reasoning";
import { ToolFallback } from "@/components/tool-fallback";
import {
  ToolGroupContent,
  ToolGroupRoot,
  ToolGroupTrigger,
} from "@/components/tool-group";
import { TooltipIconButton } from "@/components/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { CodeLocation } from "@/components/editor/code-workbench";
import { ScrollBar } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";
import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  AuiIf,
  type AssistantState,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  groupPartByType,
  MessagePrimitive,
  SelectionToolbarPrimitive,
  SuggestionPrimitive,
  ThreadPrimitive,
  type SourceMessagePart,
  type ToolCallMessagePartComponent,
  useAuiState,
} from "@assistant-ui/react";
import { useThreadTokenUsage } from "@assistant-ui/react-ai-sdk";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileCode2Icon,
  FolderTreeIcon,
  MessageSquarePlusIcon,
  MicIcon,
  MoreHorizontalIcon,
  PanelRightOpenIcon,
  PencilIcon,
  RefreshCwIcon,
  SearchIcon,
  SparklesIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useState,
  type ComponentType,
  type FC,
  type PropsWithChildren,
  type ReactNode,
} from "react";

export type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;

/**
 * Optional component overrides for the thread. `AssistantMessage` and
 * `Welcome` replace whole sections; the remaining slots override how the
 * assistant message renders tool calls and part groups. Tool UIs registered
 * by name (toolkit `render`, `useAssistantDataUI`) take precedence over
 * `ToolFallback`.
 */
export type ThreadComponents = {
  AssistantMessage?: ComponentType | undefined;
  Welcome?: ComponentType | undefined;
  ToolFallback?: ToolCallMessagePartComponent | undefined;
  ToolGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
  ReasoningGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
};

type ThreadContextValue = ThreadComponents & {
  onAskSide?: (text: string) => void;
  onOpenCode?: (location: CodeLocation) => void;
  composerExtras?: ReactNode;
  modelSelector?: ReactNode;
  threadScopeId?: string;
  contextWindow?: number;
};

export type ThreadProps = {
  components?: ThreadComponents | undefined;
  onAskSide?: (text: string) => void;
  onOpenCode?: (location: CodeLocation) => void;
  enableSelectionToolbar?: boolean;
  composerExtras?: ReactNode;
  modelSelector?: ReactNode;
  contextWindow?: number;
};

const EMPTY_COMPONENTS: ThreadContextValue = {};

const ThreadComponentsContext =
  createContext<ThreadContextValue>(EMPTY_COMPONENTS);

// Startup exposes a loading placeholder thread; treat it as a new chat so
// the composer mounts centered. Loads after startup keep the docked layout.
const isNewChatView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  (!s.thread.isLoading || s.threads.isLoading);

export const Thread: FC<ThreadProps> = ({ components = EMPTY_COMPONENTS, onAskSide, onOpenCode, enableSelectionToolbar = true, composerExtras, modelSelector, contextWindow }) => {
  const isEmpty = useAuiState(isNewChatView);
  const threadScopeId = useId();

  return (
    <ThreadComponentsContext.Provider value={{ ...components, onAskSide, onOpenCode, composerExtras, modelSelector, threadScopeId, contextWindow }}>
      <ThreadRoot isEmpty={isEmpty} enableSelectionToolbar={enableSelectionToolbar} />
    </ThreadComponentsContext.Provider>
  );
};

const ThreadRoot: FC<{ isEmpty: boolean; enableSelectionToolbar: boolean }> = ({ isEmpty, enableSelectionToolbar }) => {
  const { Welcome = ThreadWelcome, threadScopeId } = useContext(ThreadComponentsContext);

  return (
    <ScrollAreaPrimitive.Root
      render={
        <ThreadPrimitive.Root
          data-thread-scope={threadScopeId}
          className="aui-root aui-thread-root @container flex h-full flex-col bg-transparent"
        />
      }
      style={{
        ["--thread-max-width" as string]: "48rem",
        ["--composer-bg" as string]:
          "color-mix(in oklab, white 94%, var(--color-background))",
        ["--composer-radius" as string]: "1.35rem",
        ["--composer-padding" as string]: "8px",
      }}
    >
      <ScrollAreaPrimitive.Viewport
        render={
          <ThreadPrimitive.Viewport
            turnAnchor="top"
            data-slot="aui_thread-viewport"
            className="thread-viewport relative flex flex-1 flex-col overflow-x-hidden overflow-y-auto scroll-smooth"
          />
        }
      >
        <div
          className="mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-3 pt-3 sm:px-5 sm:pt-5"
        >
          <AuiIf condition={isNewChatView}>
            <Welcome />
          </AuiIf>

          <div
            data-slot="aui_message-group"
            className="mb-14 flex flex-col gap-y-7 empty:hidden sm:gap-y-8"
          >
            <ThreadPrimitive.Messages>
              {() => <ThreadMessage />}
            </ThreadPrimitive.Messages>
          </div>

          <ThreadPrimitive.ViewportFooter
            className="aui-thread-viewport-footer sticky bottom-0 mt-auto flex flex-col gap-3 overflow-visible rounded-t-(--composer-radius) bg-gradient-to-t from-white via-white/95 to-white/0 pb-3 pt-5 sm:pb-5"
          >
            <ThreadScrollToBottom />
            <ThreadFollowupSuggestions />
            <Composer />
            <AuiIf condition={(s) => isNewChatView(s) && s.composer.isEmpty}>
              <ThreadSuggestions />
            </AuiIf>
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ScrollAreaPrimitive.Viewport>
      {enableSelectionToolbar && <FloatingSelectionToolbar />}
      <ScrollBar />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  );
};

const ThreadMessage: FC = () => {
  const { AssistantMessage: AssistantMessageComponent = AssistantMessage } =
    useContext(ThreadComponentsContext);
  const role = useAuiState((s) => s.message.role);
  const isEditing = useAuiState((s) => s.message.composer.isEditing);

  if (isEditing) return <EditComposer />;
  if (role === "user") return <UserMessage />;
  return <AssistantMessageComponent />;
};

const ThreadScrollToBottom: FC = () => {
  return (
    <AuiIf condition={(s) => s.thread.messages.length > 0}>
      <ThreadPrimitive.ScrollToBottom render={<TooltipIconButton tooltip="滚动到底部" variant="outline" className="aui-thread-scroll-to-bottom absolute -top-10 z-10 self-center rounded-full border-slate-200 bg-white p-4 shadow-md disabled:invisible" />}><ArrowDownIcon /></ThreadPrimitive.ScrollToBottom>
    </AuiIf>
  );
};

const FloatingSelectionToolbar: FC = () => {
  const { onAskSide, threadScopeId } = useContext(ThreadComponentsContext);
  const [selectedText, setSelectedText] = useState("");
  const [isInScope, setIsInScope] = useState(false);

  useEffect(() => {
    const updateSelection = () => {
      const selection = window.getSelection();
      const text = selection?.toString().trim() ?? "";
      const findScope = (node: Node | null | undefined) => {
        const element = node instanceof Element ? node : node?.parentElement;
        return element
          ?.closest<HTMLElement>("[data-thread-scope]")
          ?.getAttribute("data-thread-scope");
      };
      const belongsToThread = Boolean(
        text &&
        threadScopeId &&
        findScope(selection?.anchorNode) === threadScopeId &&
        findScope(selection?.focusNode) === threadScopeId,
      );
      setIsInScope(belongsToThread);
      setSelectedText(belongsToThread ? text : "");
    };
    document.addEventListener("selectionchange", updateSelection);
    document.addEventListener("mouseup", updateSelection);
    document.addEventListener("keyup", updateSelection);
    return () => {
      document.removeEventListener("selectionchange", updateSelection);
      document.removeEventListener("mouseup", updateSelection);
      document.removeEventListener("keyup", updateSelection);
    };
  }, [threadScopeId]);

  return (
    <SelectionToolbarPrimitive.Root
      className={cn(
        "selection-toolbar items-center gap-1 rounded-lg border bg-popover px-1 py-1 shadow-md",
        isInScope ? "flex" : "hidden",
      )}
    >
      <SelectionToolbarPrimitive.Quote
        disabled={!isInScope}
        render={
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 rounded-md px-2.5 text-sm font-normal text-popover-foreground hover:bg-accent"
          />
        }
      >
        <MessageSquarePlusIcon className="size-3.5" />
        添加到对话
      </SelectionToolbarPrimitive.Quote>
      {onAskSide && (
        <Button
          variant="ghost"
          size="sm"
          type="button"
          className="h-7 gap-1.5 rounded-md px-2.5 text-sm font-normal text-popover-foreground hover:bg-accent"
          onPointerDown={(event) => {
            event.preventDefault();
          }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!isInScope) return;
            const text = (window.getSelection()?.toString().trim() || selectedText).trim();
            if (!text) return;
            onAskSide(text);
            window.getSelection()?.removeAllRanges();
          }}
        >
          <PanelRightOpenIcon className="size-3.5" />
          到侧边聊天中提问
        </Button>
      )}
    </SelectionToolbarPrimitive.Root>
  );
};

const ThreadWelcome: FC = () => {
  return (
    <div className="aui-thread-welcome-root mb-6 flex flex-col items-center px-4 text-center">
      <h1 className="aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-2xl font-semibold duration-200">
        How can I help you today?
      </h1>
    </div>
  );
};

const ThreadSuggestions: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestions flex w-full flex-wrap items-center justify-center gap-2 px-4">
      <ThreadPrimitive.Suggestions>
        {() => <ThreadSuggestionItem />}
      </ThreadPrimitive.Suggestions>
    </div>
  );
};

const ThreadSuggestionItem: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestion-display fade-in slide-in-from-bottom-2 animate-in fill-mode-both duration-200">
      <SuggestionPrimitive.Trigger send render={<Button variant="ghost" className="aui-thread-welcome-suggestion text-foreground hover:bg-muted border-border/60 h-auto gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-normal whitespace-nowrap transition-colors" />}><SuggestionPrimitive.Title className="aui-thread-welcome-suggestion-text-1" /><SuggestionPrimitive.Description className="aui-thread-welcome-suggestion-text-2 empty:hidden" /></SuggestionPrimitive.Trigger>
    </div>
  );
};

type WorkspaceQuote =
  | { type: "file"; path: string; language: string; content: string }
  | { type: "directory"; path: string; content: string };

type StudyTaskQuote = {
  type: "study-task";
  title: string;
  description: string;
  prompt: string;
};

type StructuredQuote = WorkspaceQuote | StudyTaskQuote;

const WORKSPACE_FILE_QUOTE_PATTERN = /^```workspace-file\r?\nfile:\s*([^\r\n]+)\r?\nlanguage:\s*([^\r\n]+)\r?\n([\s\S]*?)\r?\n```$/;
const WORKSPACE_DIRECTORY_QUOTE_PATTERN = /^```workspace-directory\r?\ndirectory:\s*([^\r\n]+)\r?\n([\s\S]*?)\r?\n```$/;
const STUDY_TASK_QUOTE_PATTERN = /^```study-task\r?\ntitle:\s*([^\r\n]+)\r?\ndescription:\s*([^\r\n]+)\r?\n([\s\S]*?)\r?\n```$/;

function parseWorkspaceQuote(text: string): WorkspaceQuote | null {
  const file = text.match(WORKSPACE_FILE_QUOTE_PATTERN);
  if (file) {
    return { type: "file", path: file[1], language: file[2], content: file[3] };
  }
  const directory = text.match(WORKSPACE_DIRECTORY_QUOTE_PATTERN);
  if (directory) {
    return { type: "directory", path: directory[1], content: directory[2] };
  }
  return null;
}

function parseStudyTaskQuote(text: string): StudyTaskQuote | null {
  const match = text.match(STUDY_TASK_QUOTE_PATTERN);
  if (!match) return null;
  return {
    type: "study-task",
    title: match[1].trim(),
    description: match[2].trim(),
    prompt: match[3].trim(),
  };
}

function parseStructuredQuote(text: string): StructuredQuote | null {
  return parseWorkspaceQuote(text) ?? parseStudyTaskQuote(text);
}

const ComposerQuoteCard: FC = () => {
  const quoteText = useAuiState((state) => state.composer.quote?.text ?? "");
  const structured = parseStructuredQuote(quoteText);
  const workspace = structured && structured.type !== "study-task" ? structured : null;
  const studyTask = structured?.type === "study-task" ? structured : null;
  const accent = workspace ? "indigo" : studyTask ? "violet" : "blue";

  return (
    <ComposerPrimitive.Quote
      className={cn(
        "mx-1 flex items-start gap-2 rounded-xl border px-3 py-2 text-sm",
        accent === "indigo"
          ? "border-indigo-100 bg-indigo-50/80 text-slate-700"
          : accent === "violet"
            ? "border-violet-100 bg-violet-50/80 text-slate-700"
            : "border-blue-100 bg-blue-50/80 text-slate-700",
      )}
    >
      {workspace?.type === "directory" ? (
        <FolderTreeIcon className="mt-0.5 size-4 shrink-0 text-indigo-600" />
      ) : workspace?.type === "file" ? (
        <FileCode2Icon className="mt-0.5 size-4 shrink-0 text-indigo-600" />
      ) : studyTask ? (
        <SparklesIcon className="mt-0.5 size-4 shrink-0 text-violet-600" />
      ) : (
        <MessageSquarePlusIcon className="mt-0.5 size-4 shrink-0 text-blue-600" />
      )}
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            "mb-0.5 text-[11px] font-medium",
            accent === "indigo"
              ? "text-indigo-700"
              : accent === "violet"
                ? "text-violet-700"
                : "text-blue-700",
          )}
        >
          {workspace
            ? workspace.type === "file"
              ? "已引用工作区文件"
              : "已引用工作区目录"
            : studyTask
              ? "已选择学习任务"
              : "已引用回复片段"}
        </div>
        {workspace ? (
          <>
            <div className="truncate text-xs font-medium text-slate-700" title={workspace.path}>
              {workspace.path}
            </div>
            <div className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words font-mono text-[11px] leading-4 text-slate-500">
              {workspace.content || "（空内容）"}
            </div>
          </>
        ) : studyTask ? (
          <>
            <div className="truncate text-xs font-medium text-slate-700" title={studyTask.title}>
              {studyTask.title}
            </div>
            <div className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-xs leading-5 text-slate-500">
              {studyTask.description}
              {studyTask.prompt ? ` · ${studyTask.prompt}` : ""}
            </div>
          </>
        ) : (
          <ComposerPrimitive.QuoteText className="line-clamp-3 whitespace-pre-wrap break-words text-xs leading-5" />
        )}
      </div>
      <ComposerPrimitive.QuoteDismiss
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            className={cn(
              "-me-1 -mt-1 text-slate-500",
              accent === "indigo"
                ? "hover:bg-indigo-100"
                : accent === "violet"
                  ? "hover:bg-violet-100"
                  : "hover:bg-blue-100",
            )}
            aria-label="移除引用"
            title="移除引用"
          />
        }
      >
        <XIcon className="size-3.5" />
      </ComposerPrimitive.QuoteDismiss>
    </ComposerPrimitive.Quote>
  );
};

const SentQuoteCard: FC<{ text: string }> = ({ text }) => {
  const structured = parseStructuredQuote(text);
  if (!structured) {
    return (
      <blockquote className="mb-2 border-s-2 border-white/50 ps-2.5 text-xs leading-5 text-blue-50">
        <span className="mb-0.5 block font-medium text-white">引用的回复</span>
        <span className="line-clamp-4 whitespace-pre-wrap break-words">{text}</span>
      </blockquote>
    );
  }

  if (structured.type === "study-task") {
    return (
      <div className="mb-2 overflow-hidden rounded-xl border border-white/20 bg-slate-950/30 text-left text-blue-50">
        <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
          <SparklesIcon className="size-3.5 shrink-0 text-violet-200" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-white" title={structured.title}>
            {structured.title}
          </span>
          <span className="shrink-0 text-[10px] text-blue-200">学习任务</span>
        </div>
        <div className="space-y-1 px-3 py-2 text-[12px] leading-5">
          <div className="text-blue-100">{structured.description}</div>
          <pre className="whitespace-pre-wrap break-words font-sans text-blue-50">
            {structured.prompt}
          </pre>
        </div>
      </div>
    );
  }

  const Icon = structured.type === "file" ? FileCode2Icon : FolderTreeIcon;
  return (
    <div className="mb-2 overflow-hidden rounded-xl border border-white/20 bg-slate-950/30 text-left text-blue-50">
      <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
        <Icon className="size-3.5 shrink-0 text-blue-200" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-white" title={structured.path}>
          {structured.path}
        </span>
        <span className="shrink-0 text-[10px] text-blue-200">
          {structured.type === "file" ? structured.language : "目录"}
        </span>
      </div>
      <pre className="line-clamp-5 whitespace-pre-wrap break-words px-3 py-2 font-mono text-[11px] leading-4 text-blue-50">
        {structured.content || "（空内容）"}
      </pre>
    </div>
  );
};


type TokenUsageView = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
};


function estimateTokensFromText(text: string) {
  if (!text) return 0;
  // Lightweight heuristic for mixed Chinese/English context size.
  // CJK usually maps closer to 1 token / 1-2 chars; latin closer to 1 token / 4 chars.
  let units = 0;
  for (const char of text) {
    if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(char)) {
      units += 0.9;
    } else if (/\s/.test(char)) {
      units += 0.15;
    } else {
      units += 0.28;
    }
  }
  return Math.max(0, Math.ceil(units));
}

function formatTokenCount(value?: number) {
  if (value === undefined || !Number.isFinite(value)) return "—";
  const n = Math.max(0, Math.round(value));
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number.isInteger(m) ? m.toFixed(0) : m.toFixed(1)}M`;
  }
  if (n >= 1000) {
    const k = n / 1000;
    // Prefer clean 128k over 128.0k
    return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return String(n);
}

function formatUsageFraction(used?: number, total?: number) {
  if (used === undefined) return "—";
  if (total === undefined || total <= 0) return formatTokenCount(used);
  return `${formatTokenCount(used)}/${formatTokenCount(total)}`;
}

function formatUsagePercent(used?: number, total?: number) {
  if (used === undefined || total === undefined || total <= 0) return undefined;
  return Math.min(999, Math.max(0, Math.round((used / total) * 100)));
}

function resolveContextWindow(value?: number, fallback = 128_000) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 1024) {
    return Math.floor(value);
  }
  return fallback;
}

function extractPartText(part: unknown): string {
  if (!part || typeof part !== "object") return "";
  const candidate = part as {
    type?: string;
    text?: string;
    argsText?: string;
    result?: unknown;
  };
  if ((candidate.type === "text" || candidate.type === "reasoning") && typeof candidate.text === "string") {
    return candidate.text;
  }
  if (candidate.type === "tool-call") {
    const chunks: string[] = [];
    if (typeof candidate.argsText === "string") chunks.push(candidate.argsText);
    if (candidate.result !== undefined) {
      try {
        chunks.push(JSON.stringify(candidate.result));
      } catch {
        chunks.push(String(candidate.result));
      }
    }
    return chunks.join("\n");
  }
  return "";
}

function ContextUsageRing({
  used,
  contextWindow,
  size = 16,
  className,
}: {
  used?: number;
  contextWindow?: number;
  size?: number;
  className?: string;
}) {
  if (used === undefined || !Number.isFinite(used)) return null;

  const windowSize = resolveContextWindow(contextWindow);
  // Draw the true proportion. Do not force a minimum arc, otherwise low usage
  // (e.g. 1%) looks artificially large.
  const ratio = Math.min(1, Math.max(0, used / windowSize));
  const stroke = size >= 20 ? 2 : size >= 16 ? 1.8 : 1.6;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);
  const progressColor = ratio >= 0.9
    ? "#ef4444"
    : ratio >= 0.75
      ? "#f59e0b"
      : "#3b82f6";
  const trackColor = ratio >= 0.9
    ? "#fecaca"
    : ratio >= 0.75
      ? "#fde68a"
      : "#e2e8f0";

  return (
    <div
      className={cn("relative inline-flex items-center justify-center", className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={trackColor}
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={progressColor}
          strokeWidth={stroke}
          strokeLinecap={ratio > 0.02 ? "round" : "butt"}
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className="transition-[stroke-dashoffset] duration-300"
        />
      </svg>
    </div>
  );
}


function ContextUsageTooltipBody({
  used,
  contextWindow,
  estimated,
  lastUsage,
  mode,
}: {
  used?: number;
  contextWindow?: number;
  estimated?: boolean;
  lastUsage?: TokenUsageView;
  mode: "context" | "message";
}) {
  const windowSize = resolveContextWindow(contextWindow);
  const percent = formatUsagePercent(used, windowSize);
  const rows: Array<{ label: string; value: string; emphasize?: boolean }> = [];

  rows.push({
    label: mode === "context"
      ? (estimated ? "当前上下文（估）" : "当前上下文")
      : "本轮上下文",
    value: formatTokenCount(used),
    emphasize: true,
  });

  rows.push({
    label: "总窗口",
    value: formatTokenCount(windowSize),
    emphasize: true,
  });

  rows.push({
    label: "占用比例",
    value: percent !== undefined ? `${percent}%` : "—",
    emphasize: true,
  });

  if (mode === "message" && lastUsage) {
    if (lastUsage.inputTokens !== undefined) {
      rows.push({ label: "本轮输入", value: formatTokenCount(lastUsage.inputTokens) });
    }
    if (lastUsage.outputTokens !== undefined) {
      rows.push({ label: "本轮输出", value: formatTokenCount(lastUsage.outputTokens) });
    }
    if (lastUsage.reasoningTokens !== undefined) {
      rows.push({ label: "思考", value: formatTokenCount(lastUsage.reasoningTokens) });
    }
    if (lastUsage.cachedInputTokens !== undefined) {
      rows.push({ label: "缓存", value: formatTokenCount(lastUsage.cachedInputTokens) });
    }
    if (lastUsage.totalTokens !== undefined) {
      rows.push({ label: "本轮合计", value: formatTokenCount(lastUsage.totalTokens) });
    }
  }

  if (mode === "context" && lastUsage) {
    if (lastUsage.inputTokens !== undefined) {
      rows.push({ label: "上次请求输入", value: formatTokenCount(lastUsage.inputTokens) });
    }
    if (lastUsage.outputTokens !== undefined) {
      rows.push({ label: "上次请求输出", value: formatTokenCount(lastUsage.outputTokens) });
    }
  }

  return (
    <div className="w-[14rem] overflow-hidden rounded-xl border border-slate-200/90 bg-white text-left shadow-[0_12px_30px_-18px_rgba(15,23,42,0.45)]">
      <div className="border-b border-slate-100 px-3 py-2">
        <div className="text-[11px] font-semibold tracking-wide text-slate-700">
          {mode === "context" ? "上下文占用" : "本轮 token"}
        </div>
        <div className="mt-0.5 text-[10px] leading-4 text-slate-400">
          {mode === "context"
            ? "按当前会话消息 + 输入框内容估算"
            : "来自该条回复的上游 usage"}
        </div>
        <div className="mt-2 flex items-end justify-between gap-2">
          <div className="text-sm font-semibold tabular-nums text-slate-800">
            {formatUsageFraction(used, windowSize)}
          </div>
          <div className="text-[11px] font-medium tabular-nums text-slate-500">
            {percent !== undefined ? `${percent}%` : "—"}
          </div>
        </div>
      </div>
      <div className="space-y-1.5 px-3 py-2.5">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-3 text-[11px]">
            <span className="text-slate-500">{row.label}</span>
            <span className={cn(
              "tabular-nums",
              row.emphasize ? "font-semibold text-slate-800" : "font-medium text-slate-700",
            )}>
              {row.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

const ThreadContextUsage: FC = () => {
  const { contextWindow } = useContext(ThreadComponentsContext);
  const lastUsage = useThreadTokenUsage();
  const used = useAuiState((s) => {
    const historyText = s.thread.messages
      .flatMap((message) => Array.from((message.content ?? []) as readonly unknown[]))
      .map(extractPartText)
      .filter(Boolean)
      .join("\n");
    const draft = typeof s.composer.text === "string" ? s.composer.text : "";
    const quote = typeof s.composer.quote?.text === "string" ? s.composer.quote.text : "";
    return estimateTokensFromText([historyText, draft, quote].filter(Boolean).join("\n"));
  });

  if (!used && !lastUsage) return null;

  const windowSize = resolveContextWindow(contextWindow);
  const percent = formatUsagePercent(used, windowSize);

  return (
    <TooltipProvider delay={200}>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="inline-flex size-7 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
              aria-label={`上下文占用约 ${formatTokenCount(used)} / ${formatTokenCount(windowSize)}${percent !== undefined ? `，${percent}%` : ""}`}
            />
          }
        >
          <ContextUsageRing used={used} contextWindow={windowSize} size={16} />
        </TooltipTrigger>
        <TooltipContent
          side="top"
          sideOffset={8}
          hideArrow
          className="max-w-none border-0 bg-transparent p-0 text-slate-700 shadow-none"
        >
          <ContextUsageTooltipBody
            used={used}
            contextWindow={windowSize}
            estimated
            lastUsage={lastUsage}
            mode="context"
          />
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};

const MessageTokenUsage: FC = () => {
  const { contextWindow } = useContext(ThreadComponentsContext);
  const usage = useAuiState((s) => {
    if (s.message.role !== "assistant") return undefined;
    const metadata = s.message.metadata as unknown as {
      steps?: ReadonlyArray<{ usage?: TokenUsageView }>;
      custom?: { usage?: TokenUsageView };
    };
    return metadata.custom?.usage
      ?? metadata.steps?.find((step) => step.usage)?.usage;
  });
  if (!usage) return null;

  // Message footer represents this reply's request context when available.
  const used = usage.inputTokens ?? usage.totalTokens;
  if (used === undefined) return null;
  const windowSize = resolveContextWindow(contextWindow);
  const percent = formatUsagePercent(used, windowSize);

  return (
    <div className="ms-1 flex items-center">
      <TooltipProvider delay={200}>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="inline-flex size-6 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
                aria-label={`本轮上下文 ${formatTokenCount(used)} / ${formatTokenCount(windowSize)}${percent !== undefined ? `，${percent}%` : ""}`}
              />
            }
          >
            <ContextUsageRing used={used} contextWindow={windowSize} size={14} />
          </TooltipTrigger>
          <TooltipContent
            side="top"
            sideOffset={8}
            hideArrow
            className="max-w-none border-0 bg-transparent p-0 text-slate-700 shadow-none"
          >
            <ContextUsageTooltipBody
              used={used}
              contextWindow={windowSize}
              lastUsage={usage}
              mode="message"
            />
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );
};

const Composer: FC = () => {
  return (
    <ComposerPrimitive.Root className="aui-composer-root relative flex w-full flex-col">
      <ComposerPrimitive.AttachmentDropzone
        render={
          <div
            data-slot="aui_composer-shell"
            className="data-[dragging=true]:border-ring flex w-full flex-col gap-2 rounded-(--composer-radius) border border-slate-200/90 bg-(--composer-bg) p-(--composer-padding) shadow-[0_14px_45px_-24px_rgba(15,23,42,0.25),0_2px_8px_-4px_rgba(15,23,42,0.10)] transition-[border-color,box-shadow,transform] focus-within:border-blue-300 focus-within:shadow-[0_18px_50px_-24px_rgba(37,99,235,0.28),0_2px_10px_-4px_rgba(15,23,42,0.10)] data-[dragging=true]:border-dashed data-[dragging=true]:bg-blue-50"
          />
        }
      >
        <ComposerQuoteCard />
        <ComposerAttachments />
        <ComposerPrimitive.Input
          placeholder="输入你的学习问题…"
          className="aui-composer-input caret-blue-600 placeholder:text-slate-400 max-h-40 min-h-11 w-full resize-none bg-transparent px-2.5 py-1.5 text-[15px] leading-6 text-slate-800 outline-none sm:text-base"
          rows={1}
          autoFocus
          enterKeyHint="send"
          aria-label="输入消息"
        />
        <ComposerAction />
      </ComposerPrimitive.AttachmentDropzone>
    </ComposerPrimitive.Root>
  );
};

const ComposerAction: FC = () => {
  const { composerExtras, modelSelector } = useContext(ThreadComponentsContext);

  return (
    <div className="aui-composer-action-wrapper relative flex items-center justify-between">
      <ComposerAddAttachment />
      <div className="flex min-w-0 items-center gap-1.5">
        {composerExtras && <div className="flex min-w-0 items-center">{composerExtras}</div>}
        <ThreadContextUsage />
        {modelSelector && <div className="me-1 flex min-w-0 items-center">{modelSelector}</div>}
        <AuiIf condition={(s) => s.thread.capabilities.dictation}>
          <AuiIf condition={(s) => s.composer.dictation == null}>
          <ComposerPrimitive.Dictate render={<TooltipIconButton tooltip="语音输入" side="bottom" type="button" variant="ghost" size="icon" className="aui-composer-dictate size-8 rounded-full" aria-label="开始语音输入" />}><MicIcon className="aui-composer-dictate-icon size-4" /></ComposerPrimitive.Dictate>
          </AuiIf>
          <AuiIf condition={(s) => s.composer.dictation != null}>
          <ComposerPrimitive.StopDictation render={<TooltipIconButton tooltip="停止语音输入" side="bottom" type="button" variant="ghost" size="icon" className="aui-composer-stop-dictation text-destructive size-8 rounded-full" aria-label="停止语音输入" />}><SquareIcon className="aui-composer-stop-dictation-icon size-3.5 animate-pulse fill-current" /></ComposerPrimitive.StopDictation>
          </AuiIf>
        </AuiIf>
        <AuiIf condition={(s) => !s.thread.isRunning}>
          <ComposerPrimitive.Send render={<TooltipIconButton tooltip="发送消息" side="bottom" type="button" variant="default" size="icon" className="aui-composer-send size-8 rounded-full bg-blue-600 text-white shadow-sm hover:bg-blue-700" aria-label="发送消息" />}><ArrowUpIcon className="aui-composer-send-icon size-4.5" /></ComposerPrimitive.Send>
        </AuiIf>
        <AuiIf condition={(s) => s.thread.isRunning}>
          <ComposerPrimitive.Cancel render={<Button type="button" variant="default" size="icon" className="aui-composer-cancel size-8 rounded-full bg-blue-600" aria-label="停止生成" />}><SquareIcon className="aui-composer-cancel-icon size-3.5 fill-current" /></ComposerPrimitive.Cancel>
        </AuiIf>
      </div>
    </div>
  );
};

const MessageError: FC = () => {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 rounded-md border p-3 text-sm dark:text-red-200">
        <ErrorPrimitive.Message className="aui-message-error-message line-clamp-2" />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

type UrlSource = Extract<SourceMessagePart, { sourceType: "url" }>;

const SearchSource: FC<{ source: UrlSource }> = ({ source }) => {
  let hostname = "网页来源";
  try {
    hostname = new URL(source.url).hostname.replace(/^www\./, "");
  } catch {
    // Keep the fallback label for malformed third-party source URLs.
  }

  return (
    <a
      data-slot="aui_search-source"
      href={source.url}
      target="_blank"
      rel="noreferrer noopener"
      className="mb-1.5 flex w-fit max-w-full items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/80 px-2.5 py-1.5 text-xs text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
    >
      <SearchIcon className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{source.title || hostname}</span>
      <span className="hidden shrink-0 text-[10px] text-slate-400 sm:inline">{hostname}</span>
      <ExternalLinkIcon className="size-3 shrink-0" />
    </a>
  );
};

const AssistantMessage: FC = () => {
  const {
    ToolFallback: ToolFallbackComponent = ToolFallback,
    ToolGroup,
    ReasoningGroup,
  } = useContext(ThreadComponentsContext);

  const ACTION_BAR_PT = "pt-1.5";
  // Keep the action bar inside the contained root's paint box, then cancel its reserved space in flow.
  const ACTION_BAR_HEIGHT = `min-h-7.5 ${ACTION_BAR_PT}`;

  return (
    <MessagePrimitive.Root
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      className="fade-in slide-in-from-bottom-1 animate-in relative -mb-7.5 pb-7.5 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <div
        data-slot="aui_assistant-message-content"
        className="text-foreground flex items-start gap-3 px-1 leading-relaxed wrap-break-word sm:px-2"
      >
        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-blue-100 bg-blue-50 text-blue-600 shadow-sm" aria-hidden="true">
          <SparklesIcon className="size-4" />
        </div>
        <div className="min-w-0 flex-1 pt-0.5">
          <MessagePrimitive.GroupedParts
            groupBy={groupPartByType({
              reasoning: ["group-chainOfThought", "group-reasoning"],
              "tool-call": ["group-chainOfThought", "group-tool"],
              "standalone-tool-call": [],
              source: ["group-sources"],
            })}
          >
            {({ part, children }) => {
              switch (part.type) {
              case "group-chainOfThought":
                return <div data-slot="aui_chain-of-thought">{children}</div>;
              case "group-sources":
                return (
                  <div className="mt-4 border-t border-slate-200/70 pt-3" data-slot="aui_search-sources">
                    <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                      参考来源
                    </div>
                    {children}
                  </div>
                );
              case "group-tool":
                if (ToolGroup) {
                  return <ToolGroup group={part}>{children}</ToolGroup>;
                }
                return (
                  <ToolGroupRoot variant="ghost">
                    <ToolGroupTrigger
                      count={part.indices.length}
                      active={part.status.type === "running"}
                    />
                    <ToolGroupContent>{children}</ToolGroupContent>
                  </ToolGroupRoot>
                );
              case "group-reasoning": {
                if (ReasoningGroup) {
                  return (
                    <ReasoningGroup group={part}>{children}</ReasoningGroup>
                  );
                }
                const running = part.status.type === "running";
                return (
                  <ReasoningRoot defaultOpen streaming={running}>
                    <ReasoningTrigger active={running} />
                    <ReasoningContent aria-busy={running}>
                      <ReasoningText>{children}</ReasoningText>
                    </ReasoningContent>
                  </ReasoningRoot>
                );
              }
              case "text":
                return <MarkdownText />;
              case "reasoning":
                return <Reasoning {...part} />;
              case "source":
                return part.sourceType === "url" ? <SearchSource source={part} /> : null;
              case "tool-call":
                return part.toolUI ?? <ToolFallbackComponent {...part} />;
              case "data":
                return part.dataRendererUI;
              case "indicator":
                return (
                  <span
                    data-slot="aui_assistant-message-indicator"
                    className="animate-pulse font-sans"
                    aria-label="Assistant is working"
                  >
                    {"●"}
                  </span>
                );
                default:
                  return null;
              }
            }}
          </MessagePrimitive.GroupedParts>
          <MessageError />
        </div>
      </div>

      <div
        data-slot="aui_assistant-message-footer"
        className={cn("ms-11 flex items-center gap-2", ACTION_BAR_HEIGHT)}
      >
        <BranchPicker />
        <MessageTokenUsage />
        <AssistantActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

const AssistantActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-1 flex gap-1 duration-200"
    >
      <ActionBarPrimitive.Copy render={<TooltipIconButton tooltip="复制" />}><AuiIf condition={(s) => s.message.isCopied}>
                      <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
                    </AuiIf><AuiIf condition={(s) => !s.message.isCopied}>
                      <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
                    </AuiIf></ActionBarPrimitive.Copy>
      <ActionBarPrimitive.Reload render={<TooltipIconButton tooltip="重新生成" />}><RefreshCwIcon /></ActionBarPrimitive.Reload>
      <ActionBarMorePrimitive.Root>
        <ActionBarMorePrimitive.Trigger render={<TooltipIconButton tooltip="更多" className="data-[state=open]:bg-accent" />}><MoreHorizontalIcon /></ActionBarMorePrimitive.Trigger>
        <ActionBarMorePrimitive.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="aui-action-bar-more-content bg-popover/95 text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-xl border p-1.5 shadow-lg backdrop-blur-sm"
        >
          <ActionBarPrimitive.ExportMarkdown render={<ActionBarMorePrimitive.Item className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none" />}><DownloadIcon className="size-4" />导出为 Markdown
                              </ActionBarPrimitive.ExportMarkdown>
        </ActionBarMorePrimitive.Content>
      </ActionBarMorePrimitive.Root>
    </ActionBarPrimitive.Root>
  );
};

const UserMessage: FC = () => {
  return (
    <MessagePrimitive.Root
      data-slot="aui_user-message-root"
      className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(0,1fr)] content-start gap-y-2 px-2 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
      data-role="user"
    >
      <UserMessageAttachments />

      <div className="aui-user-message-content-wrapper relative col-start-1 ms-auto w-fit min-w-[3rem] max-w-[90%] sm:max-w-[85%]">
        <div className="aui-user-message-content peer min-w-0 whitespace-pre-wrap break-words rounded-2xl rounded-tr-md bg-blue-600 px-4 py-2.5 text-white shadow-sm shadow-blue-600/10 empty:hidden">
          <MessagePrimitive.Quote>
            {({ text }) => <SentQuoteCard text={text} />}
          </MessagePrimitive.Quote>
          <MessagePrimitive.Parts components={{ Text: UserMessageText }} />
        </div>
        <div className="aui-user-action-bar-wrapper absolute start-0 top-1/2 -translate-x-full -translate-y-1/2 pe-2 peer-empty:hidden rtl:translate-x-full">
          <UserActionBar />
        </div>
      </div>

      <BranchPicker
        data-slot="aui_user-branch-picker"
        className="col-span-full col-start-1 row-start-3 -me-1 justify-end"
      />
    </MessagePrimitive.Root>
  );
};

const CODE_CONTEXT_PATTERN = /```code-context\r?\nfile:\s*([^\r\n]+)\r?\nlines:\s*(\d+)\s*-\s*(\d+)\r?\nlanguage:\s*([^\r\n]+)\r?\n([\s\S]*?)\r?\n```\s*$/;

const UserMessageText: FC<{ text: string }> = ({ text }) => {
  const { onOpenCode } = useContext(ThreadComponentsContext);
  const match = text.match(CODE_CONTEXT_PATTERN);
  if (!match) return <>{text}</>;

  const [, path, startLineText, endLineText, language, code] = match;
  const prompt = text.slice(0, match.index).trim();
  const startLine = Number(startLineText);
  const endLine = Number(endLineText);

  return (
    <div className="space-y-2.5">
      {prompt && <div className="whitespace-pre-wrap">{prompt}</div>}
      <div className="overflow-hidden rounded-xl border border-white/25 bg-slate-950/95 text-left text-slate-100 shadow-sm">
        <button
          type="button"
          className="flex w-full items-center gap-2 border-b border-white/10 px-3 py-2 text-xs transition-colors hover:bg-white/10"
          onClick={() => onOpenCode?.({
            id: `message-code-${Date.now()}`,
            path,
            line: startLine,
            endLine,
          })}
          title={onOpenCode ? "在编辑器中打开" : path}
        >
          <FileCode2Icon className="size-3.5 shrink-0 text-blue-300" />
          <span className="min-w-0 flex-1 truncate font-medium">{path}</span>
          <span className="shrink-0 text-slate-400">L{startLine}–{endLine}</span>
          {onOpenCode && <ExternalLinkIcon className="size-3 shrink-0 text-slate-400" />}
        </button>
        <div className="max-h-64 overflow-auto p-3 font-mono text-[12px] leading-5">
          <div className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">{language}</div>
          <pre className="whitespace-pre-wrap break-words">{code}</pre>
        </div>
      </div>
    </div>
  );
};

const UserActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-user-action-bar-root flex flex-col items-end"
    >
      <ActionBarPrimitive.Edit render={<TooltipIconButton tooltip="编辑" className="aui-user-action-edit" />}><PencilIcon /></ActionBarPrimitive.Edit>
    </ActionBarPrimitive.Root>
  );
};

const EditComposer: FC = () => {
  return (
    <MessagePrimitive.Root
      data-slot="aui_edit-composer-wrapper"
      className="flex flex-col px-2 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <ComposerPrimitive.Root className="aui-edit-composer-root border-border/60 dark:border-muted-foreground/15 ms-auto flex w-full max-w-[85%] flex-col rounded-(--composer-radius) border bg-(--composer-bg) shadow-[0_4px_16px_-8px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none">
        <ComposerPrimitive.Input
          className="aui-edit-composer-input text-foreground min-h-14 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none"
          autoFocus
        />
        <div className="aui-edit-composer-footer mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
          <ComposerPrimitive.Cancel render={<Button variant="ghost" size="sm" className="h-8 rounded-full px-3.5" />}>取消
                              </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send render={<Button size="sm" className="h-8 rounded-full px-3.5" />}>更新
                              </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};

const BranchPicker: FC<BranchPickerPrimitive.Root.Props> = ({
  className,
  ...rest
}) => {
  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn(
        "aui-branch-picker-root text-muted-foreground -ms-2 me-2 inline-flex items-center text-xs",
        className,
      )}
      {...rest}
    >
      <BranchPickerPrimitive.Previous render={<TooltipIconButton tooltip="上一个版本" />}><ChevronLeftIcon /></BranchPickerPrimitive.Previous>
      <span className="aui-branch-picker-state font-medium">
        <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
      </span>
      <BranchPickerPrimitive.Next render={<TooltipIconButton tooltip="下一个版本" />}><ChevronRightIcon /></BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
};
