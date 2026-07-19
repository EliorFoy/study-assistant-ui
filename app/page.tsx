"use client";

import { AssistantSidebar } from "@/components/assistant-sidebar";
import { Thread } from "@/components/thread";
import { ThreadList } from "@/components/thread-list";
import { ModelSelector, type ModelOption } from "@/components/model-selector";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { createLocalStorageAdapter, createSimpleTitleAdapter } from "@assistant-ui/core/react";
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useAui,
  useAuiState,
  useLocalRuntime,
  useRemoteThreadListRuntime,
  useThreadRuntime,
  type ChatModelAdapter,
  type ChatModelRunOptions,
  type ExportedMessageRepository,
  type ExportedMessageRepositoryItem,
  type ThreadHistoryAdapter,
  type ThreadMessage,
} from "@assistant-ui/react";
import {
  BookOpen,
  BrainCircuit,
  ChevronRight,
  CircleHelp,
  Eraser,
  Eye,
  EyeOff,
  FileText,
  Globe2,
  GraduationCap,
  Lightbulb,
  Menu,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Save,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

type ProviderKind = "openai-chat" | "openai-responses" | "anthropic";
type WebSearchProvider = "bing" | "tavily" | "searxng";

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

type ProviderConfig = {
  provider: ProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  stream: boolean;
  anthropicVersion: string;
  headersJson: string;
  webSearchProvider: WebSearchProvider;
  webSearchBaseUrl: string;
  webSearchApiKey: string;
  webSearchMaxResults: number;
};

type WebSearchResult = {
  id?: string;
  title: string;
  url: string;
  snippet?: string;
  provider?: string;
};

const SETTINGS_KEY = "study-assistant-ui:settings:v1";
const HISTORY_KEY = "study-assistant-ui:main-thread:v1";
const SIDE_MODEL_KEY = "study-assistant-ui:side-model:v1";
const SIDE_THREAD_HISTORY_KEY = "study-assistant-ui:side-thread:v1";

const DEFAULT_SETTINGS: ProviderConfig = {
  provider: "openai-chat",
  baseUrl: "http://127.0.0.1:8095/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  temperature: 0.2,
  maxTokens: 4096,
  stream: true,
  anthropicVersion: "2023-06-01",
  headersJson: "{}",
  webSearchProvider: "bing",
  webSearchBaseUrl: "",
  webSearchApiKey: "",
  webSearchMaxResults: 5,
};

function parseSettings(value: string | null): ProviderConfig {
  if (!value) return DEFAULT_SETTINGS;
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(value) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function safeJsonHeaders(headersJson: string) {
  if (!headersJson.trim()) return {};
  const parsed = JSON.parse(headersJson);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const entries = Object.entries(parsed);
  if (entries.some(([, value]) => typeof value !== "string")) {
    throw new Error("自定义请求头的键和值都必须是字符串");
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

const PROVIDER_LABELS: Record<ProviderKind, string> = {
  "openai-chat": "OpenAI Chat",
  "openai-responses": "OpenAI Responses",
  anthropic: "Anthropic",
};

const SEARCH_PROVIDER_DEFAULT_URLS: Record<WebSearchProvider, string> = {
  bing: "",
  tavily: "https://api.tavily.com",
  searxng: "http://127.0.0.1:8080",
};

function normalizeProviderConfig(config: ProviderConfig) {
  return {
    provider: config.provider,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    temperature: Number(config.temperature),
    maxTokens: Number(config.maxTokens),
    stream: Boolean(config.stream),
    anthropicVersion: config.anthropicVersion,
    headers: safeJsonHeaders(config.headersJson),
  };
}

function normalizeWebSearchConfig(config: ProviderConfig, query: string, enabled: boolean) {
  return {
    enabled,
    provider: config.webSearchProvider,
    baseUrl: config.webSearchBaseUrl.trim(),
    apiKey: config.webSearchApiKey.trim(),
    maxResults: Math.min(10, Math.max(1, Number(config.webSearchMaxResults) || 5)),
    query: query.trim().slice(0, 500),
  };
}

function extractText(message: ThreadMessage): string {
  const contentText = message.content
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "reasoning") return part.text;
      if (part.type === "source" && part.sourceType === "url") {
        const metadata = part.providerMetadata as
          | { webSearch?: { snippet?: string } }
          | undefined;
        return [
          `[网页来源] ${part.title || part.url}`,
          part.url,
          metadata?.webSearch?.snippet,
        ]
          .filter(Boolean)
          .join("\n");
      }
      return "";
    })
    .join("\n")
    .trim();

  const attachmentText = (message.attachments ?? [])
    .map((attachment) => {
      const text = attachment.content
        ?.map((part) => (part.type === "text" ? part.text : ""))
        .join("\n")
        .trim();
      return text ? `[${attachment.name}]\n${text}` : "";
    })
    .filter(Boolean)
    .join("\n\n");

  return [attachmentText, contentText].filter(Boolean).join("\n\n").trim();
}

function extractSearchQuery(message: ThreadMessage) {
  const contentText = message.content
    .map((part) => {
      if (part.type === "text" || part.type === "reasoning") return part.text;
      return "";
    })
    .join("\n")
    .trim();
  const quote = (message.metadata?.custom as { quote?: { text?: string } } | undefined)?.quote?.text
    ?.trim();

  if (contentText || quote) return [contentText, quote].filter(Boolean).join("\n\n");

  return (message.attachments ?? [])
    .flatMap((attachment) => attachment.content ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

function quotePrefix(message: ThreadMessage) {
  const quote = (message.metadata?.custom as { quote?: { text?: string } } | undefined)?.quote;
  const text = quote?.text?.trim();
  return text ? `引用的上文：
${text}

` : "";
}

function toApiMessages(messages: readonly ThreadMessage[]): ChatMessage[] {
  return messages
    .map((message) => ({
      role: message.role as ChatMessage["role"],
      content: `${message.role === "user" ? quotePrefix(message) : ""}${extractText(message)}`.trim(),
    }))
    .filter((message) => message.content.length > 0 && ["system", "user", "assistant"].includes(message.role));
}

type AppStreamUpdate =
  | { type: "delta"; text: string }
  | { type: "search-started" }
  | { type: "search-results"; results: WebSearchResult[] };

async function readAppSSE(
  response: Response,
  onUpdate: (update: AppStreamUpdate) => void,
) {
  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(errorText || `${response.status} ${response.statusText}`);
  }
  if (!response.body) throw new Error("浏览器没有收到可读响应流");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processFrame = (frame: string) => {
    const event = frame.match(/^event:\s*(.+)$/m)?.[1]?.trim();
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!event || !data) return;
    const json = JSON.parse(data);
    if (event === "delta") {
      onUpdate({ type: "delta", text: String(json.text ?? "") });
    }
    if (event === "search_started") {
      onUpdate({ type: "search-started" });
    }
    if (event === "search_results" && Array.isArray(json.results)) {
      onUpdate({ type: "search-results", results: json.results as WebSearchResult[] });
    }
    if (event === "error") throw new Error(String(json.message ?? "模型请求失败"));
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      processFrame(frame);
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) processFrame(buffer);
}

async function* streamAppResponse(response: Response) {
  let text = "";
  let statusText = "";
  let sources: WebSearchResult[] = [];
  const pending: AppStreamUpdate[] = [];
  let resolveNext: (() => void) | undefined;
  let done = false;
  let streamError: unknown;

  readAppSSE(response, (update) => {
    pending.push(update);
    resolveNext?.();
  })
    .catch((error) => {
      streamError = error;
    })
    .finally(() => {
      done = true;
      resolveNext?.();
    });

  while (!done || pending.length) {
    if (!pending.length) {
      await new Promise<void>((resolve) => (resolveNext = resolve));
      resolveNext = undefined;
    }

    while (pending.length) {
      const update = pending.shift();
      if (!update) continue;
      if (update.type === "delta") {
        text += update.text;
        statusText = "";
      } else if (update.type === "search-started") {
        statusText = "正在联网搜索…";
      } else {
        sources = update.results;
        statusText = `已找到 ${sources.length} 个网页来源，正在整理回答…`;
      }

      const sourceParts = sources.map((source, index) => ({
        type: "source" as const,
        sourceType: "url" as const,
        id: source.id || `web-search-${index + 1}`,
        url: source.url,
        title: `[${index + 1}] ${source.title}`,
        providerMetadata: {
          webSearch: {
            provider: source.provider ?? "web",
            snippet: source.snippet ?? "",
          },
        },
      }));

      yield {
        content: [
          ...(text || statusText
            ? [{ type: "text" as const, text: text || statusText }]
            : []),
          ...(text ? sourceParts : []),
        ],
      };
    }

    if (streamError) throw streamError;
  }

  if (streamError) throw streamError;

  if (!text && sources.length) {
    yield {
      content: sources.map((source, index) => ({
        type: "source" as const,
        sourceType: "url" as const,
        id: source.id || `web-search-${index + 1}`,
        url: source.url,
        title: `[${index + 1}] ${source.title}`,
      })),
    };
  }
}

function createHistoryAdapter(key: string): ThreadHistoryAdapter {
  const empty: ExportedMessageRepository = { headId: null, messages: [] };

  const read = (): ExportedMessageRepository => {
    if (typeof window === "undefined") return empty;
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || "null");
      if (!parsed || !Array.isArray(parsed.messages)) return empty;
      return parsed as ExportedMessageRepository;
    } catch {
      return empty;
    }
  };

  const write = (repo: ExportedMessageRepository) => {
    if (typeof window !== "undefined") localStorage.setItem(key, JSON.stringify(repo));
  };

  return {
    async load() {
      return read();
    },
    async append(item: ExportedMessageRepositoryItem) {
      const repo = read();
      const nextMessages = repo.messages.filter((entry) => entry.message.id !== item.message.id);
      nextMessages.push(item);
      write({ ...repo, headId: item.message.id, messages: nextMessages });
    },
    async delete(items: ExportedMessageRepositoryItem[]) {
      const deleted = new Set(items.map((item) => item.message.id));
      const repo = read();
      const messages = repo.messages.filter((entry) => !deleted.has(entry.message.id));
      const headId = messages.at(-1)?.message.id ?? null;
      write({ ...repo, headId, messages });
    },
  };
}

function useStudyChatAdapter(settings: ProviderConfig): ChatModelAdapter {
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  return useMemo<ChatModelAdapter>(
    () => ({
      async *run(options: ChatModelRunOptions) {
        const messages = toApiMessages(options.messages);
        if (!messages.length) throw new Error("没有可发送给模型的消息");
        const latestUserMessage = [...options.messages]
          .reverse()
          .find((message) => message.role === "user");
        const search = normalizeWebSearchConfig(
          settingsRef.current,
          latestUserMessage ? extractSearchQuery(latestUserMessage) : "",
          options.runConfig.custom?.webSearch === true,
        );

        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            config: normalizeProviderConfig(settingsRef.current),
            messages,
            search,
          }),
          signal: options.abortSignal,
        });
        yield* streamAppResponse(response);
      },
    }),
    [],
  );
}

function EmptyThread() {
  const starters = [
    {
      icon: BrainCircuit,
      title: "拆解一个难懂概念",
      description: "用类比和例子循序讲解",
      prompt: "请用通俗的类比和具体例子，帮我理解这个概念：",
      tone: "blue",
    },
    {
      icon: FileText,
      title: "整理学习笔记",
      description: "提炼框架、重点与结论",
      prompt: "请帮我把下面的内容整理成结构清晰的学习笔记：",
      tone: "violet",
    },
    {
      icon: CircleHelp,
      title: "出题检验掌握度",
      description: "由浅入深生成练习题",
      prompt: "请围绕这个主题出 5 道由浅入深的练习题，先不要给答案：",
      tone: "amber",
    },
    {
      icon: Lightbulb,
      title: "制定学习计划",
      description: "把目标拆成可执行步骤",
      prompt: "请根据我的目标和时间，制定一份可执行的学习计划：",
      tone: "emerald",
    },
  ] as const;

  const toneClasses = {
    blue: "bg-blue-50 text-blue-600 group-hover:bg-blue-600 group-hover:text-white",
    violet: "bg-violet-50 text-violet-600 group-hover:bg-violet-600 group-hover:text-white",
    amber: "bg-amber-50 text-amber-600 group-hover:bg-amber-500 group-hover:text-white",
    emerald: "bg-emerald-50 text-emerald-600 group-hover:bg-emerald-600 group-hover:text-white",
  } as const;

  return (
    <ThreadPrimitive.Empty>
      <div className="mx-auto flex w-full max-w-2xl flex-col items-center justify-center px-1 pb-8 pt-8 text-center sm:pt-14">
        <div className="mb-5 flex items-center gap-2 rounded-full border border-blue-100 bg-blue-50/80 px-3 py-1 text-xs font-medium text-blue-700 shadow-sm shadow-blue-100/50">
          <Sparkles size={13} />
          AI 学习伙伴
        </div>
        <div className="relative mb-5">
          <div className="absolute inset-0 rounded-3xl bg-blue-500/20 blur-xl" />
          <div className="relative rounded-3xl bg-gradient-to-br from-blue-600 to-indigo-600 p-3.5 text-white shadow-lg shadow-blue-600/20">
            <GraduationCap size={29} strokeWidth={1.8} />
          </div>
        </div>
        <h2 className="text-balance text-2xl font-semibold tracking-tight text-slate-950 sm:text-3xl">
          今天想学点什么？
        </h2>
        <p className="mt-2 max-w-lg text-pretty text-sm leading-6 text-slate-500 sm:text-[15px]">
          提问、整理资料或检验知识点。也可以选中回复片段，开启侧边追问。
        </p>

        <div className="mt-7 grid w-full grid-cols-1 gap-2.5 text-left sm:grid-cols-2">
          {starters.map(({ icon: Icon, title, description, prompt, tone }) => (
            <ThreadPrimitive.Suggestion
              key={title}
              prompt={prompt}
              className="group flex min-h-20 items-center gap-3 rounded-2xl border border-slate-200/80 bg-white/80 p-3.5 text-left shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all duration-200 hover:-translate-y-0.5 hover:border-blue-200 hover:bg-white hover:shadow-[0_12px_28px_-18px_rgba(37,99,235,0.35)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-blue-100"
              aria-label={`${title}：${description}`}
            >
              <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl transition-colors ${toneClasses[tone]}`}>
                <Icon size={19} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-slate-800">{title}</span>
                <span className="mt-0.5 block text-xs leading-5 text-slate-500">{description}</span>
              </span>
              <ChevronRight size={16} className="shrink-0 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-500" />
            </ThreadPrimitive.Suggestion>
          ))}
        </div>
      </div>
    </ThreadPrimitive.Empty>
  );
}

function LeftHistorySidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const isAccessible = open || isDesktop;

  return (
    <>
      {open && (
        <Button
          variant="ghost"
          type="button"
          aria-label="关闭会话列表"
          onClick={onClose}
          className="fixed inset-0 z-40 h-auto rounded-none bg-slate-950/25 p-0 backdrop-blur-[2px] hover:bg-slate-950/25 lg:hidden"
        />
      )}
      <aside
        aria-hidden={!isAccessible}
        inert={!isAccessible}
        className={`fixed inset-y-0 left-0 z-50 flex h-full w-[17.5rem] shrink-0 flex-col border-r border-slate-200/80 bg-slate-50/95 p-3 shadow-2xl shadow-slate-950/10 backdrop-blur-xl transition-transform duration-200 ease-out lg:static lg:z-auto lg:translate-x-0 lg:shadow-none ${open ? "translate-x-0" : "-translate-x-full"}`}
        onClickCapture={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest('[data-slot="aui_thread-list-item-trigger"], [data-slot="aui_thread-list-new"]')) {
            onClose();
          }
        }}
      >
        <div className="mb-3 flex h-11 items-center justify-between px-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-600/20">
              <GraduationCap size={20} strokeWidth={1.9} />
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold tracking-tight text-slate-950">智学助手</div>
              <div className="truncate text-[10px] font-medium uppercase tracking-[0.12em] text-slate-400">Study workspace</div>
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon"
            type="button"
            title="关闭会话列表"
            aria-label="关闭会话列表"
            onClick={onClose}
            className="size-9 rounded-lg text-slate-500 hover:bg-slate-200/70 lg:hidden"
          >
            <X size={17} />
          </Button>
        </div>

        <div className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
          学习会话
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <ThreadList />
        </div>

        <div className="mt-3 flex items-center gap-2 rounded-xl border border-slate-200/80 bg-white/70 px-3 py-2.5 text-xs text-slate-500">
          <ShieldCheck size={15} className="text-emerald-500" />
          <span>会话数据保存在本地</span>
        </div>
      </aside>
    </>
  );
}

function ClearMainButton() {
  const thread = useThreadRuntime();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-9 rounded-xl px-2.5 text-slate-600 hover:bg-slate-100 sm:px-3"
      onClick={() => {
        if (!confirm("确认清空主对话历史？")) return;
        localStorage.removeItem(HISTORY_KEY);
        thread.reset();
      }}
      type="button"
      title="清空当前对话"
      aria-label="清空当前对话"
    >
      <Eraser size={15} /> <span className="hidden sm:inline">清空</span>
    </Button>
  );
}

function formatThreadContext(messages: readonly ThreadMessage[]) {
  const context = messages
    .slice(-20)
    .map((message, index) => {
      const role = message.role === "assistant" ? "AI" : message.role === "user" ? "用户" : "系统";
      const text = `${message.role === "user" ? quotePrefix(message) : ""}${extractText(message)}`.trim();
      return text ? `${index + 1}. ${role}: ${text}` : "";
    })
    .filter(Boolean)
    .join("\n\n");

  const maxLength = 12_000;
  return context.length > maxLength
    ? `（已省略较早内容）\n\n${context.slice(-maxLength)}`
    : context;
}

function WebSearchToggle() {
  const api = useAui();
  const runConfig = useAuiState((state) => state.composer.runConfig);
  const isRunning = useAuiState((state) => state.thread.isRunning);
  const enabled = runConfig.custom?.webSearch === true;

  return (
    <Button
      type="button"
      variant={enabled ? "secondary" : "ghost"}
      size="sm"
      aria-pressed={enabled}
      aria-label={isRunning ? "当前回答生成中" : enabled ? "关闭联网搜索" : "开启联网搜索"}
      title={isRunning ? "当前回答生成中，下次发送前可切换" : enabled ? "联网搜索已开启" : "联网搜索已关闭"}
      disabled={isRunning}
      className={enabled
        ? "h-8 rounded-full bg-blue-50 px-2 text-blue-700 hover:bg-blue-100"
        : "h-8 rounded-full px-2 text-slate-500 hover:bg-slate-100"}
      onClick={() => {
        api.composer().setRunConfig({
          ...runConfig,
          custom: {
            ...runConfig.custom,
            webSearch: !enabled,
          },
        });
      }}
    >
      <Globe2 className="size-3.5" />
      <span className="hidden text-xs sm:inline">联网</span>
    </Button>
  );
}



function useSideChatAdapter(settings: ProviderConfig, sideModel: string, contextText: string): ChatModelAdapter {
  const settingsRef = useRef(settings);
  const sideModelRef = useRef(sideModel);
  const contextRef = useRef(contextText);

  useEffect(() => {
    settingsRef.current = settings;
    sideModelRef.current = sideModel;
    contextRef.current = contextText;
  }, [settings, sideModel, contextText]);

  return useMemo<ChatModelAdapter>(
    () => ({
      async *run(options: ChatModelRunOptions) {
        const baseMessages = toApiMessages(options.messages);
        const context = contextRef.current.trim();
        const messages: ChatMessage[] = context
          ? [
              {
                role: "system",
                content: `你是学习辅导助手。用户从主对话打开了侧边聊天，请基于以下主对话上下文回答，但不要在回复里机械复述上下文。\n\n${context}`,
              },
              ...baseMessages,
            ]
          : baseMessages;

        const config = {
          ...normalizeProviderConfig(settingsRef.current),
          model: sideModelRef.current.trim() || settingsRef.current.model,
        };
        const latestUserMessage = [...options.messages]
          .reverse()
          .find((message) => message.role === "user");
        const search = normalizeWebSearchConfig(
          settingsRef.current,
          latestUserMessage ? extractSearchQuery(latestUserMessage) : "",
          options.runConfig.custom?.webSearch === true,
        );
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ config, messages, search }),
          signal: options.abortSignal,
        });
        yield* streamAppResponse(response);
      },
    }),
    [],
  );
}

function SideWelcome() {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center justify-center px-6 py-12 text-center text-slate-500">
      <div className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
        <BookOpen size={23} />
      </div>
      <div className="text-sm font-medium text-slate-700">开启一条学习支线</div>
      <div className="mt-1.5 text-xs leading-5 text-slate-500">
        继续追问选中的主对话内容，思路不会打断主会话。
      </div>
    </div>
  );
}

function getSideModelOptions(settings: ProviderConfig, sideModel: string): ModelOption[] {
  const ids = [
    settings.model,
    sideModel,
    "gpt-4o-mini",
    "gpt-4.1-mini",
    "gpt-4.1",
    "claude-3-5-sonnet-latest",
    "claude-3-5-haiku-latest",
    "local-model",
  ]
    .map((id) => id.trim())
    .filter(Boolean);
  return Array.from(new Set(ids)).map((id) => ({
    id,
    name: id,
    description: id === settings.model ? "主聊天当前模型" : undefined,
  }));
}

function SideChat({ open, setOpen, selectedText, selectedContext, settings, onClearQuote, onNewSession }: {
  open: boolean;
  setOpen: (open: boolean) => void;
  selectedText: string;
  selectedContext: string;
  settings: ProviderConfig;
  onClearQuote?: () => void;
  onNewSession?: () => void;
}) {
  const [sideModel, setSideModel] = useState("");
  const sideModelOptions = useMemo(() => getSideModelOptions(settings, sideModel), [settings, sideModel]);
  const trimmedSelected = selectedText.trim();
  const trimmedContext = selectedContext.trim();
  const hasQuote = Boolean(trimmedSelected || trimmedContext);
  const contextText = useMemo(() => {
    if (!hasQuote) return "";
    return `用户选中的片段：\n${trimmedSelected || "无"}\n\n主对话上下文：\n${trimmedContext || "无"}`;
  }, [hasQuote, trimmedSelected, trimmedContext]);
  const adapter = useSideChatAdapter(settings, sideModel, contextText);
  const historyAdapter = useMemo(() => createHistoryAdapter(SIDE_THREAD_HISTORY_KEY), []);
  const runtime = useLocalRuntime(adapter, { adapters: { history: historyAdapter } });
  const SideComposerModelSelector = () => (
    <ModelSelector
      models={sideModelOptions}
      value={sideModel.trim() || settings.model}
      onValueChange={(model) => setSideModel(model === settings.model ? "" : model)}
      searchable
      variant="ghost"
      size="sm"
      align="end"
      className="max-w-44 rounded-full px-2"
      contentClassName="z-[90]"
    />
  );

  // Load the persisted side-chat model choice once. History is intentionally
  // *not* wiped on unmount anymore — a fresh session is triggered explicitly by
  // "新建" or by capturing a new quote (MainApp remounts this component).
  useEffect(() => {
    setSideModel(localStorage.getItem(SIDE_MODEL_KEY) || "");
  }, []);

  useEffect(() => {
    localStorage.setItem(SIDE_MODEL_KEY, sideModel);
  }, [sideModel]);

  if (!open) return null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white">
      <div className="flex min-h-16 items-center justify-between gap-2 border-b border-slate-200/80 bg-white/90 px-4 py-2.5 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
            <PanelRightOpen size={18} />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900">学习支线</h2>
            <p className="truncate text-[11px] text-slate-500">基于主对话上下文继续探索</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            title="新建会话（清空侧边历史与引用）"
            className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
            onClick={() => onNewSession?.()}
          >
            <Plus size={12} /> 新建
          </Button>
          <Button
            variant="ghost"
            size="icon"
            type="button"
            title="关闭侧边聊天"
            aria-label="关闭侧边聊天"
            className="size-9 rounded-lg text-slate-500 hover:bg-slate-100"
            onClick={() => setOpen(false)}
          >
            <X size={17} />
          </Button>
        </div>
      </div>

      {hasQuote && (
        <div className="border-b border-blue-100 bg-blue-50/60 px-4 py-3 text-xs">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-blue-700">
              <PanelRightOpen size={12} />
              已引用主对话内容
            </div>
            {onClearQuote && (
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={onClearQuote}
                className="h-6 rounded-md px-1.5 text-blue-600 hover:bg-blue-100/70"
              >
                清除引用
              </Button>
            )}
          </div>
          {trimmedSelected && (
            <div className="rounded-xl border border-blue-100 bg-white/90 px-3 py-2 shadow-sm shadow-blue-100/30">
              <div className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words leading-5 text-slate-700">{trimmedSelected}</div>
            </div>
          )}
          {trimmedContext && (
            <Collapsible className="mt-1.5">
              <CollapsibleTrigger className="group flex items-center gap-1 text-slate-500 outline-none hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-blue-200">
                <ChevronRight className="size-3 transition-transform group-data-panel-open:rotate-90" />
                主对话上下文预览
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-white/70 px-2.5 py-1.5 text-slate-600">
                {trimmedContext}
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1">
        <AssistantRuntimeProvider runtime={runtime}>
          <Thread
            components={{ Welcome: SideWelcome }}
            enableSelectionToolbar={false}
            composerExtras={<WebSearchToggle />}
            modelSelector={<SideComposerModelSelector />}
          />
        </AssistantRuntimeProvider>
      </div>
    </div>
  );
}

function SettingsSidePanel({ open, setOpen, settings, setSettings }: {
  open: boolean;
  setOpen: (open: boolean) => void;
  settings: ProviderConfig;
  setSettings: (next: ProviderConfig) => void;
}) {
  const [draft, setDraft] = useState(settings);
  const [formError, setFormError] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);

  useEffect(() => {
    setDraft(settings);
    setFormError(null);
    setShowApiKey(false);
  }, [settings, open]);

  const save = () => {
    try {
      if (!draft.baseUrl.trim()) throw new Error("请填写 Base URL");
      if (!draft.model.trim()) throw new Error("请填写模型名称");
      if (!Number.isFinite(draft.temperature) || draft.temperature < 0 || draft.temperature > 2) {
        throw new Error("Temperature 需要在 0 到 2 之间");
      }
      if (!Number.isFinite(draft.maxTokens) || draft.maxTokens < 1) {
        throw new Error("Max tokens 必须大于 0");
      }
      if (!Number.isFinite(draft.webSearchMaxResults) || draft.webSearchMaxResults < 1 || draft.webSearchMaxResults > 10) {
        throw new Error("搜索结果数量需要在 1 到 10 之间");
      }
      if (draft.webSearchProvider === "tavily" && !draft.webSearchApiKey.trim()) {
        throw new Error("使用 Tavily 搜索时需要填写 API Key");
      }
      if (draft.webSearchProvider !== "bing") {
        try {
          const searchUrl = new URL(draft.webSearchBaseUrl.trim());
          if (!["http:", "https:"].includes(searchUrl.protocol)) {
            throw new Error("搜索服务地址只支持 HTTP 或 HTTPS");
          }
        } catch (error) {
          if (error instanceof Error && error.message === "搜索服务地址只支持 HTTP 或 HTTPS") {
            throw error;
          }
          throw new Error("请填写有效的搜索服务地址");
        }
      }
      safeJsonHeaders(draft.headersJson);
      const normalized = {
        ...draft,
        baseUrl: draft.baseUrl.trim().replace(/\/$/, ""),
        model: draft.model.trim(),
      };
      setFormError(null);
      setSettings(normalized);
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalized));
      setOpen(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "设置内容无效");
    }
  };

  if (!open) return null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white">
      <div className="flex min-h-16 items-center justify-between gap-2 border-b border-slate-200/80 bg-white/90 px-4 py-2.5 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
            <Settings size={18} />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900">模型与 API</h2>
            <p className="truncate text-[11px] text-slate-500">配置当前对话使用的模型服务</p>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="size-9 rounded-lg text-slate-500 hover:bg-slate-100"
          onClick={() => setOpen(false)}
          type="button"
          title="关闭"
          aria-label="关闭设置"
        >
          <X size={17} />
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-5">
        <div className="mb-5 flex gap-2.5 rounded-2xl border border-emerald-100 bg-emerald-50/70 p-3 text-xs leading-5 text-emerald-800">
          <ShieldCheck size={17} className="mt-0.5 shrink-0 text-emerald-600" />
          <p>API Key 仅保存在当前浏览器中，请勿在共享设备上保存个人密钥。</p>
        </div>

        <section>
          <div className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">连接配置</div>
          <div className="space-y-4">
            <label className="settings-field">
              <span>API 类型</span>
              <NativeSelect
                className="settings-input"
                value={draft.provider}
                onChange={(e) => {
                  const provider = e.target.value as ProviderKind;
                  setDraft((prev) => ({
                    ...prev,
                    provider,
                    baseUrl:
                      provider === "anthropic"
                        ? "https://api.anthropic.com/v1"
                        : provider === "openai-responses"
                          ? "https://api.openai.com/v1"
                          : prev.baseUrl || "http://127.0.0.1:8095/v1",
                  }));
                }}
              >
                <option value="openai-chat">OpenAI Chat Completions</option>
                <option value="openai-responses">OpenAI Responses</option>
                <option value="anthropic">Anthropic Messages</option>
              </NativeSelect>
            </label>

            <label className="settings-field">
              <span>Base URL</span>
              <Input
                className="settings-input"
                placeholder="https://api.openai.com/v1"
                value={draft.baseUrl}
                onChange={(e) => setDraft((prev) => ({ ...prev, baseUrl: e.target.value }))}
              />
            </label>

            <label className="settings-field">
              <span>API Key <span className="font-normal text-slate-400">（本地服务可留空）</span></span>
              <div className="relative">
                <Input
                  className="settings-input pr-11"
                  type={showApiKey ? "text" : "password"}
                  autoComplete="off"
                  placeholder="sk-..."
                  value={draft.apiKey}
                  onChange={(e) => setDraft((prev) => ({ ...prev, apiKey: e.target.value }))}
                />
                <Button
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  aria-label={showApiKey ? "隐藏 API Key" : "显示 API Key"}
                  title={showApiKey ? "隐藏 API Key" : "显示 API Key"}
                  onClick={() => setShowApiKey((visible) => !visible)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                >
                  {showApiKey ? <EyeOff size={16} /> : <Eye size={16} />}
                </Button>
              </div>
            </label>

            <label className="settings-field">
              <span>模型名称</span>
              <Input
                className="settings-input"
                placeholder="gpt-4o-mini"
                value={draft.model}
                onChange={(e) => setDraft((prev) => ({ ...prev, model: e.target.value }))}
              />
            </label>
          </div>
        </section>

        <section className="mt-7">
          <div className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">联网搜索</div>
          <div className="mb-4 rounded-xl border border-blue-100 bg-blue-50/60 px-3 py-2.5 text-xs leading-5 text-blue-800">
            在输入框下方开启“联网”后，系统会先检索网页，再让当前模型结合来源回答。网页内容会作为不可信外部资料处理。
          </div>

          <div className="space-y-4">
            <label className="settings-field">
              <span>搜索服务</span>
              <NativeSelect
                className="settings-input"
                value={draft.webSearchProvider}
                onChange={(event) => {
                  const provider = event.target.value as WebSearchProvider;
                  setDraft((previous) => ({
                    ...previous,
                    webSearchProvider: provider,
                    webSearchBaseUrl: SEARCH_PROVIDER_DEFAULT_URLS[provider],
                  }));
                }}
              >
                <option value="bing">Bing（免 API Key）</option>
                <option value="tavily">Tavily</option>
                <option value="searxng">SearXNG（自建）</option>
              </NativeSelect>
            </label>

            {draft.webSearchProvider === "bing" && (
              <p className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5 text-xs leading-5 text-slate-500">
                默认使用 Bing RSS；不可用时自动回退到 DuckDuckGo，无需额外密钥。
              </p>
            )}

            {draft.webSearchProvider !== "bing" && (
              <label className="settings-field">
                <span>{draft.webSearchProvider === "tavily" ? "Tavily API 地址" : "SearXNG 地址"}</span>
                <Input
                  className="settings-input"
                  placeholder={SEARCH_PROVIDER_DEFAULT_URLS[draft.webSearchProvider]}
                  value={draft.webSearchBaseUrl}
                  onChange={(event) => setDraft((previous) => ({
                    ...previous,
                    webSearchBaseUrl: event.target.value,
                  }))}
                />
              </label>
            )}

            {draft.webSearchProvider === "tavily" && (
              <label className="settings-field">
                <span>Tavily API Key</span>
                <Input
                  className="settings-input"
                  type="password"
                  autoComplete="off"
                  placeholder="tvly-..."
                  value={draft.webSearchApiKey}
                  onChange={(event) => setDraft((previous) => ({
                    ...previous,
                    webSearchApiKey: event.target.value,
                  }))}
                />
              </label>
            )}

            <label className="settings-field">
              <span>最多引用结果</span>
              <Input
                className="settings-input"
                type="number"
                min="1"
                max="10"
                value={draft.webSearchMaxResults}
                onChange={(event) => setDraft((previous) => ({
                  ...previous,
                  webSearchMaxResults: Number(event.target.value),
                }))}
              />
            </label>
          </div>
        </section>

        <section className="mt-7">
          <div className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">生成参数</div>
          <div className="grid grid-cols-2 gap-3">
            <label className="settings-field">
              <span>Temperature</span>
              <Input className="settings-input" type="number" min="0" max="2" step="0.1" value={draft.temperature} onChange={(e) => setDraft((prev) => ({ ...prev, temperature: Number(e.target.value) }))} />
            </label>
            <label className="settings-field">
              <span>Max tokens</span>
              <Input className="settings-input" type="number" min="1" value={draft.maxTokens} onChange={(e) => setDraft((prev) => ({ ...prev, maxTokens: Number(e.target.value) }))} />
            </label>
          </div>

          {draft.provider === "anthropic" && (
            <label className="settings-field mt-4">
              <span>Anthropic-Version</span>
              <Input className="settings-input" value={draft.anthropicVersion} onChange={(e) => setDraft((prev) => ({ ...prev, anthropicVersion: e.target.value }))} />
            </label>
          )}

          <label className="mt-4 flex cursor-pointer items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/60 px-3 py-2.5 text-sm font-medium text-slate-700">
            <span>
              流式输出
              <span className="mt-0.5 block text-[11px] font-normal text-slate-400">边生成边显示回复内容</span>
            </span>
            <Switch
              checked={draft.stream}
              onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, stream: checked }))}
              aria-label="流式输出"
            />
          </label>
        </section>

        <section className="mt-7">
          <label className="settings-field">
            <span>自定义请求头 <span className="font-normal text-slate-400">（JSON，可选）</span></span>
            <Textarea className="settings-input min-h-24 resize-y font-mono text-xs leading-5" spellCheck={false} value={draft.headersJson} onChange={(e) => setDraft((prev) => ({ ...prev, headersJson: e.target.value }))} />
          </label>
        </section>

        {formError && (
          <div role="alert" className="mt-4 rounded-xl border border-red-100 bg-red-50 px-3 py-2.5 text-xs text-red-700">
            {formError}
          </div>
        )}
      </div>

      <div className="flex gap-2 border-t border-slate-200/80 bg-white p-4">
        <Button
          variant="outline"
          size="lg"
          className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50"
          onClick={() => {
            setDraft(DEFAULT_SETTINGS);
            setFormError(null);
          }}
          type="button"
          title="恢复默认设置"
        >
          <RotateCcw size={15} />
          默认
        </Button>
        <Button size="lg" className="h-11 flex-1 rounded-xl bg-blue-600 px-4 font-semibold text-white shadow-md shadow-blue-600/20 hover:bg-blue-700" onClick={save} type="button">
          <Save size={16} /> 保存设置
        </Button>
      </div>
    </div>
  );
}


async function serverStorageGetItem(key: string) {
  try {
    const response = await fetch(`/api/storage?key=${encodeURIComponent(key)}`, { cache: "no-store" });
    if (response.ok) {
      const data = (await response.json()) as { value: string | null };
      if (data.value !== null) return data.value;
    }
  } catch {
    // fall back to browser storage below
  }
  return localStorage.getItem(key);
}

async function serverStorageSetItem(key: string, value: string) {
  localStorage.setItem(key, value);
  await fetch(`/api/storage?key=${encodeURIComponent(key)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value }),
  }).catch(() => undefined);
}

async function serverStorageRemoveItem(key: string) {
  localStorage.removeItem(key);
  await fetch(`/api/storage?key=${encodeURIComponent(key)}`, { method: "DELETE" }).catch(() => undefined);
}

function MainApp() {
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [sideMode, setSideMode] = useState<"chat" | "settings" | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedText, setSelectedText] = useState("");
  const [selectedContext, setSelectedContext] = useState("");
  const [sideResetTick, setSideResetTick] = useState(0);

  useEffect(() => {
    const loaded = parseSettings(localStorage.getItem(SETTINGS_KEY));
    setSettings(loaded);

    // Migrate the earlier single-thread local history into assistant-ui's local thread list.
    const oldRepo = localStorage.getItem(HISTORY_KEY);
    const threadListKey = "study-assistant-ui:thread-list:threads";
    if (oldRepo && !localStorage.getItem(threadListKey)) {
      const remoteId = "imported-main-thread";
      localStorage.setItem(
        threadListKey,
        JSON.stringify([{ remoteId, status: "regular", title: "导入的旧学习会话" }]),
      );
      localStorage.setItem(`study-assistant-ui:thread-list:messages:${remoteId}`, oldRepo);
      localStorage.removeItem(HISTORY_KEY);
    }
  }, []);

  const adapter = useStudyChatAdapter(settings);
  const threadListAdapter = useMemo(
    () =>
      createLocalStorageAdapter({
        prefix: "study-assistant-ui:thread-list:",
        storage: {
          getItem: serverStorageGetItem,
          setItem: serverStorageSetItem,
          removeItem: serverStorageRemoveItem,
        },
        titleGenerator: createSimpleTitleAdapter(),
      }),
    [],
  );
  const runtime = useRemoteThreadListRuntime({
    adapter: threadListAdapter,
    runtimeHook: () => useLocalRuntime(adapter),
  });
  const mainModelOptions = useMemo(() => getSideModelOptions(settings, ""), [settings]);
  const setMainModel = (model: string) => {
    const next = { ...settings, model };
    setSettings(next);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  };

  const askInSide = (text: string) => {
    // Capturing a new quote starts a fresh side-chat session so the new quote
    // isn’t mixed with old history. If the user wants to keep chatting on the
    // previous side session they can close it without clicking the toolbar.
    if (typeof window !== "undefined") {
      localStorage.removeItem(SIDE_THREAD_HISTORY_KEY);
    }
    setSelectedText(text);
    setSelectedContext(formatThreadContext(runtime.thread.getState().messages));
    setSideMode("chat");
    setSideResetTick((tick) => tick + 1);
  };

  const clearSideQuote = () => {
    setSelectedText("");
    setSelectedContext("");
  };

  const newSideSession = () => {
    if (typeof window !== "undefined") {
      localStorage.removeItem(SIDE_THREAD_HISTORY_KEY);
    }
    setSelectedText("");
    setSelectedContext("");
    setSideResetTick((tick) => tick + 1);
  };

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div className="flex h-[100dvh] overflow-hidden bg-slate-50">
        <LeftHistorySidebar open={historyOpen} onClose={() => setHistoryOpen(false)} />
        <AssistantSidebar
          onClose={() => setSideMode(null)}
          assistant={
            sideMode === "chat" ? (
              <SideChat
                key={sideResetTick}
                open
                setOpen={(open) => setSideMode(open ? "chat" : null)}
                selectedText={selectedText}
                selectedContext={selectedContext}
                settings={settings}
                onClearQuote={clearSideQuote}
                onNewSession={newSideSession}
              />
            ) : sideMode === "settings" ? (
              <SettingsSidePanel
                open
                setOpen={(open) => setSideMode(open ? "settings" : null)}
                settings={settings}
                setSettings={setSettings}
              />
            ) : null
          }
        >
        <main className="relative flex h-full min-w-0 flex-1 flex-col bg-white">
          <header className="relative z-20 flex min-h-16 items-center justify-between gap-2 border-b border-slate-200/70 bg-white/85 px-2.5 py-2 backdrop-blur-xl sm:px-4">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <Button
                variant="ghost"
                size="icon"
                className="size-9 rounded-xl text-slate-600 lg:hidden"
                type="button"
                title="打开会话列表"
                aria-label="打开会话列表"
                onClick={() => setHistoryOpen(true)}
              >
                <Menu size={18} />
              </Button>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="truncate text-[15px] font-semibold tracking-tight text-slate-950 sm:text-base">学习空间</h1>
                  <span className="hidden items-center gap-1 rounded-full border border-emerald-100 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700 md:inline-flex">
                    <span className="size-1.5 rounded-full bg-emerald-500" />
                    本地就绪
                  </span>
                </div>
                <p
                  className="max-w-[9rem] truncate text-[11px] text-slate-500 sm:max-w-[18rem] sm:text-xs md:max-w-[26rem]"
                  title={`${PROVIDER_LABELS[settings.provider]} · ${settings.model} · ${settings.baseUrl || "未设置 Base URL"}`}
                >
                  {PROVIDER_LABELS[settings.provider]} <span className="text-slate-300">·</span> {settings.model}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
              <ClearMainButton />
              <Button
                variant={sideMode === "chat" ? "secondary" : "ghost"}
                size="sm"
                className={`h-9 rounded-xl px-2.5 sm:px-3 ${sideMode === "chat" ? "bg-blue-50 text-blue-700 hover:bg-blue-100" : "text-slate-600 hover:bg-slate-100"}`}
                type="button"
                title="侧边聊天"
                aria-label="侧边聊天"
                onClick={() => setSideMode((mode) => (mode === "chat" ? null : "chat"))}
              >
                <PanelRightOpen size={15} /> <span className="hidden sm:inline">学习支线</span>
              </Button>
              <Button
                variant={sideMode === "settings" ? "secondary" : "ghost"}
                size="sm"
                className={`h-9 rounded-xl px-2.5 sm:px-3 ${sideMode === "settings" ? "bg-slate-100 text-slate-900" : "text-slate-600 hover:bg-slate-100"}`}
                type="button"
                title="API 设置"
                aria-label="API 设置"
                onClick={() => setSideMode((mode) => (mode === "settings" ? null : "settings"))}
              >
                <Settings size={15} /> <span className="hidden sm:inline">设置</span>
              </Button>
            </div>
          </header>

          <div className="study-thread-surface min-h-0 flex-1">
            <Thread
              onAskSide={askInSide}
              components={{ Welcome: EmptyThread }}
              composerExtras={<WebSearchToggle />}
              modelSelector={
                <ModelSelector
                  models={mainModelOptions}
                  value={settings.model}
                  onValueChange={setMainModel}
                  searchable
                  size="sm"
                  variant="ghost"
                  align="end"
                  className="max-w-36 justify-between rounded-full px-2 text-slate-600 sm:max-w-44"
                  contentClassName="z-[90]"
                />
              }
            />
          </div>
        </main>
        </AssistantSidebar>
      </div>
    </AssistantRuntimeProvider>
  );
}

export default function Page() {
  return <MainApp />;
}




