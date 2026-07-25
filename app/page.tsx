"use client";

import { AssistantSidebar } from "@/components/assistant-sidebar";
import { CodeLearningShell } from "@/components/code-learning-shell";
import type { CodeLocation, CodeSelectionPayload } from "@/components/editor/code-workbench";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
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
  type ThreadAssistantMessagePart,
  type ToolCallMessagePart,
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
  Code2,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  FileText,
  Globe2,
  GraduationCap,
  Lightbulb,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Save,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type ProviderKind = "openai-chat" | "openai-responses" | "anthropic";
type WebSearchProvider = "bing" | "tavily" | "searxng";
type ReasoningEffort = "none" | "low" | "medium" | "high";
type ReasoningProtocol = "auto" | "openai" | "chat-template" | "disabled";

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

type ProviderConfig = {
  provider: ProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  models: string[];
  temperature: number;
  maxTokens: number;
  contextWindow: number;
  /** When true, keep the user-entered context window instead of auto-inferring. */
  contextWindowManual: boolean;
  limitOutputTokens: boolean;
  stream: boolean;
  anthropicVersion: string;
  headersJson: string;
  reasoningEffort: ReasoningEffort;
  reasoningProtocol: ReasoningProtocol;
  webSearchProvider: WebSearchProvider;
  webSearchBaseUrl: string;
  webSearchApiKey: string;
  webSearchMaxResults: number;
};

type SideMode = "chat" | "settings" | null;

type PendingSideQuote = {
  id: string;
  text: string;
  /** Optional draft to put into the side composer input (not auto-sent). */
  draftText?: string;
};

type ApiConnectionConfig = Pick<
  ProviderConfig,
  | "provider"
  | "baseUrl"
  | "apiKey"
  | "model"
  | "models"
  | "temperature"
  | "maxTokens"
  | "contextWindow"
  | "contextWindowManual"
  | "limitOutputTokens"
  | "stream"
  | "anthropicVersion"
  | "headersJson"
  | "reasoningEffort"
  | "reasoningProtocol"
>;

type ApiProfile = {
  id: string;
  name: string;
  config: ApiConnectionConfig;
};

type ApiProfileStore = {
  version: 1;
  activeId: string;
  profiles: ApiProfile[];
};

type WebSearchResult = {
  id?: string;
  title: string;
  url: string;
  snippet?: string;
  provider?: string;
};

const SETTINGS_KEY = "study-assistant-ui:settings:v1";
const API_PROFILES_KEY = "study-assistant-ui:api-profiles:v1";
const HISTORY_KEY = "study-assistant-ui:main-thread:v1";
const SIDE_MODEL_KEY = "study-assistant-ui:side-model:v1";
const SIDE_THREAD_HISTORY_KEY = "study-assistant-ui:side-thread:v1";
const REASONING_EFFORT_KEY = "study-assistant-ui:reasoning-effort:v1";
const HISTORY_OPEN_KEY = "study-assistant-ui:history-open:v1";
const WORKSPACE_MODE_KEY = "study-assistant-ui:workspace-mode:v1";
const CODE_AGENT_KEY = "study-assistant-ui:code-agent:v1";

const DEFAULT_SETTINGS: ProviderConfig = {
  provider: "openai-chat",
  baseUrl: "http://127.0.0.1:8095/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  models: ["gpt-4o-mini"],
  temperature: 0.2,
  maxTokens: 4096,
  contextWindow: 128000,
  contextWindowManual: false,
  limitOutputTokens: false,
  stream: true,
  anthropicVersion: "2023-06-01",
  headersJson: "{}",
  reasoningEffort: "none",
  reasoningProtocol: "auto",
  webSearchProvider: "bing",
  webSearchBaseUrl: "",
  webSearchApiKey: "",
  webSearchMaxResults: 5,
};


function parseContextWindowToken(value: string) {
  const raw = value.trim().toLowerCase().replace(/,/g, "");
  const match = raw.match(/^(\d+(?:\.\d+)?)(k|m)?$/);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const unit = match[2];
  if (unit === "m") return Math.round(amount * 1_000_000);
  if (unit === "k") return Math.round(amount * 1000);
  return Math.round(amount);
}

function inferContextWindow(modelName: string, fallback = 128_000) {
  const model = modelName.trim().toLowerCase();
  if (!model) return fallback;

  // Explicit size tags in model names, e.g. 262k / 1m / 200000.
  // Avoid bare 5-7 digit matches like "35b" timestamps; only accept k/m or context/window labels,
  // or full token counts that look like windows (>= 8192).
  const tagged = model.match(/(?:^|[^a-z0-9])(\d+(?:\.\d+)?)(k|m)(?:[^a-z0-9]|$)/i)
    ?? model.match(/(?:ctx|context|window)[-_:/ ]?(\d+(?:\.\d+)?)(k|m)?/i);
  if (tagged) {
    const token = `${tagged[1]}${(tagged[2] || "").toLowerCase()}`;
    const parsed = parseContextWindowToken(token);
    if (parsed && parsed >= 1024) return parsed;
  }
  const bareCount = model.match(/(?:^|[^a-z0-9])(\d{4,7})(?:[^a-z0-9]|$)/);
  if (bareCount) {
    const parsed = Number(bareCount[1]);
    if (Number.isFinite(parsed) && parsed >= 8192 && parsed <= 2_000_000) return Math.floor(parsed);
  }

  // Higher-context families first.
  if (/gemini-1\.5|gemini-2\.0|gemini-2\.5|gemini-3|gemini/.test(model)) {
    if (/flash|pro|ultra|thinking/.test(model)) return 1_000_000;
    return 1_000_000;
  }
  if (/claude-(?:3(\.|-)?5|3-7|4|sonnet-4|opus-4|haiku-3\.5)/.test(model)
    || /claude-3-5|claude-3\.5|claude-3-7|claude-4/.test(model)) {
    return 200_000;
  }
  if (/claude-3-opus|claude-3-sonnet|claude-3-haiku/.test(model)) return 200_000;
  if (/gpt-4\.1|gpt-4o|o1|o3|o4|chatgpt-4o/.test(model)) return 128_000;
  if (/gpt-4-turbo|gpt-4-1106|gpt-4-0125/.test(model)) return 128_000;
  if (/gpt-3\.5-turbo-16k|gpt-3\.5/.test(model)) return 16_384;
  if (/deepseek-r1|deepseek-reasoner|deepseek-v3|deepseek-v4|deepseek-chat|deepseek/.test(model)) {
    if (/r1|reasoner/.test(model)) return 128_000;
    if (/v4|v3\.2|v3/.test(model)) return 128_000;
    return 64_000;
  }
  if (/qwen3|qwen2\.5|qwen2|qwq|qwen/.test(model)) {
    if (/1m|1000k/.test(model)) return 1_000_000;
    if (/262k|256k|250k/.test(model)) return 262_144;
    if (/128k|131k|131072/.test(model)) return 131_072;
    if (/64k/.test(model)) return 65_536;
    if (/32k/.test(model)) return 32_768;
    if (/16k/.test(model)) return 16_384;
    // Local/quantized Qwen often runs with 32k-128k depending on serve args.
    // Prefer 128k for 3.x general chat unless a smaller tag is present.
    if (/qwen3|qwq/.test(model)) return 131_072;
    return 32_768;
  }
  if (/llama-3\.1|llama3\.1|llama-3\.2|llama3\.2|llama-3\.3|llama3\.3/.test(model)) return 128_000;
  if (/llama-3|llama3/.test(model)) return 8_192;
  if (/mistral-large|mistral-small|mistral-nemo|mixtral|codestral|mistral/.test(model)) {
    if (/nemo|large/.test(model)) return 128_000;
    return 32_768;
  }
  if (/command-r|command_r|cohere/.test(model)) return 128_000;
  if (/yi-large|yi-1\.5|01-ai|yi-/.test(model)) return 32_768;
  if (/glm-4|chatglm|zhipu/.test(model)) {
    if (/long|128k|200k/.test(model)) return 128_000;
    return 128_000;
  }
  if (/kimi|moonshot/.test(model)) {
    if (/128k|200k|1m/.test(model)) return 128_000;
    return 128_000;
  }
  if (/doubao|seed|volc/.test(model)) return 128_000;
  if (/phi-4|phi-3/.test(model)) return 16_384;
  if (/gemma-2|gemma2|gemma-3|gemma3/.test(model)) return 8_192;

  return fallback;
}


function getEffectiveContextWindow(settings: ProviderConfig, modelName?: string) {
  const model = (modelName ?? settings.model ?? "").trim() || settings.model;
  const saved = typeof settings.contextWindow === "number" && Number.isFinite(settings.contextWindow) && settings.contextWindow > 0
    ? Math.floor(settings.contextWindow)
    : undefined;
  if (settings.contextWindowManual && saved !== undefined) return saved;
  if (saved !== undefined && (!modelName || modelName === settings.model)) return saved;
  return inferContextWindow(model || settings.model);
}

function withInferredContextWindow(
  config: Pick<ProviderConfig, "model" | "contextWindow"> & Partial<ProviderConfig> & {
    contextWindowManual?: boolean;
  },
  previousModel?: string,
  options?: { forceInfer?: boolean },
) {
  const inferred = inferContextWindow(config.model);
  const current = typeof config.contextWindow === "number" && Number.isFinite(config.contextWindow) && config.contextWindow > 0
    ? Math.floor(config.contextWindow)
    : undefined;
  const manual = config.contextWindowManual === true;

  // Explicit force only wins when the user has not locked a manual window.
  if (options?.forceInfer && !manual) return inferred;
  if (manual && current !== undefined) return current;
  if (current === undefined) return inferred;

  // Non-manual value: if model changed, refresh to the new model default.
  if (previousModel && previousModel !== config.model) return inferred;
  return current;
}

const LEGACY_PLACEHOLDER_MODELS = new Set(["local-model"]);

function normalizeModelList(value: unknown, currentModel: string) {
  // Accept the old textarea format only while migrating existing settings.
  // New settings are always stored as an explicit array managed by the UI.
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/\r?\n|,/)
      : [];
  return Array.from(
    new Set(
      [...values, currentModel]
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => Boolean(item) && !LEGACY_PLACEHOLDER_MODELS.has(item)),
    ),
  );
}

function parseSettings(value: string | null): ProviderConfig {
  if (!value) return DEFAULT_SETTINGS;
  try {
    const parsed = { ...DEFAULT_SETTINGS, ...JSON.parse(value) } as ProviderConfig;
    const normalized = {
      ...parsed,
      models: normalizeModelList(parsed.models, parsed.model),
      reasoningEffort: REASONING_EFFORTS.includes(parsed.reasoningEffort)
        ? parsed.reasoningEffort
        : DEFAULT_SETTINGS.reasoningEffort,
      reasoningProtocol: REASONING_PROTOCOLS.includes(parsed.reasoningProtocol)
        ? parsed.reasoningProtocol
        : DEFAULT_SETTINGS.reasoningProtocol,
      limitOutputTokens: typeof parsed.limitOutputTokens === "boolean"
        ? parsed.limitOutputTokens
        : DEFAULT_SETTINGS.limitOutputTokens,
      contextWindowManual: typeof (parsed as { contextWindowManual?: unknown }).contextWindowManual === "boolean"
        ? Boolean((parsed as { contextWindowManual?: boolean }).contextWindowManual)
        : false,
      contextWindow: (() => {
        const modelName = typeof parsed.model === "string" ? parsed.model : DEFAULT_SETTINGS.model;
        const saved = typeof parsed.contextWindow === "number" && Number.isFinite(parsed.contextWindow) && parsed.contextWindow > 0
          ? Math.floor(parsed.contextWindow)
          : undefined;
        const manual = typeof (parsed as { contextWindowManual?: unknown }).contextWindowManual === "boolean"
          ? Boolean((parsed as { contextWindowManual?: boolean }).contextWindowManual)
          : false;
        if (manual && saved !== undefined) return saved;
        if (saved === undefined) return inferContextWindow(modelName);
        // Legacy profiles without the manual flag: keep non-default values as manual-like overrides.
        return saved;
      })(),
    };
    // If legacy profile has a non-inferred window and no flag, treat it as manual.
    if (!normalized.contextWindowManual) {
      const inferred = inferContextWindow(normalized.model);
      if (normalized.contextWindow !== inferred && normalized.contextWindow !== DEFAULT_SETTINGS.contextWindow) {
        normalized.contextWindowManual = true;
      } else if (normalized.contextWindow === DEFAULT_SETTINGS.contextWindow) {
        normalized.contextWindow = inferred;
      }
    }
    return normalized;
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

const PROVIDER_OPTIONS: ModelOption[] = [
  {
    id: "openai-chat",
    name: "OpenAI Chat Completions",
    description: "兼容大多数第三方 /v1/chat/completions 服务",
  },
  {
    id: "openai-responses",
    name: "OpenAI Responses",
    description: "使用 /v1/responses 与原生 reasoning 输出",
  },
  {
    id: "anthropic",
    name: "Anthropic Messages",
    description: "使用 /v1/messages 协议",
  },
];

const SEARCH_PROVIDER_OPTIONS: ModelOption[] = [
  { id: "bing", name: "Bing", description: "免 API Key，失败时回退 DuckDuckGo" },
  { id: "tavily", name: "Tavily", description: "需要 Tavily API Key" },
  { id: "searxng", name: "SearXNG", description: "连接自建搜索服务" },
];

const REASONING_PROTOCOL_OPTIONS: ModelOption[] = [
  { id: "auto", name: "自动判断", description: "按模型名称和服务地址选择协议" },
  { id: "openai", name: "OpenAI reasoning_effort", description: "适合 OpenAI 与多数兼容网关" },
  { id: "chat-template", name: "Qwen / vLLM chat_template_kwargs", description: "适合本地 Qwen、vLLM 与 Ollama" },
  { id: "disabled", name: "关闭思考参数", description: "不发送额外 thinking 字段" },
];

const SEARCH_PROVIDER_DEFAULT_URLS: Record<WebSearchProvider, string> = {
  bing: "",
  tavily: "https://api.tavily.com",
  searxng: "http://127.0.0.1:8080",
};

const API_PROVIDERS: readonly ProviderKind[] = [
  "openai-chat",
  "openai-responses",
  "anthropic",
];

const REASONING_EFFORTS: readonly ReasoningEffort[] = [
  "none",
  "low",
  "medium",
  "high",
];

const REASONING_PROTOCOLS: readonly ReasoningProtocol[] = [
  "auto",
  "openai",
  "chat-template",
  "disabled",
];

const REASONING_EFFORT_OPTIONS = [
  { id: "none", name: "关闭" },
  { id: "low", name: "低" },
  { id: "medium", name: "中" },
  { id: "high", name: "高" },
] as const;

function pickApiConnectionConfig(settings: ProviderConfig): ApiConnectionConfig {
  return {
    provider: settings.provider,
    baseUrl: settings.baseUrl,
    apiKey: settings.apiKey,
    model: settings.model,
    models: normalizeModelList(settings.models, settings.model),
    temperature: settings.temperature,
    maxTokens: settings.maxTokens,
    contextWindow: settings.contextWindow,
    contextWindowManual: settings.contextWindowManual,
    limitOutputTokens: settings.limitOutputTokens,
    stream: settings.stream,
    anthropicVersion: settings.anthropicVersion,
    headersJson: settings.headersJson,
    reasoningEffort: settings.reasoningEffort,
    reasoningProtocol: settings.reasoningProtocol,
  };
}

function applyApiConnectionConfig(
  settings: ProviderConfig,
  config: ApiConnectionConfig,
): ProviderConfig {
  return { ...settings, ...config };
}

function defaultApiProfileName(config: ApiConnectionConfig) {
  return `${PROVIDER_LABELS[config.provider]} · ${config.model}`;
}

function getApiProfileOptions(store: ApiProfileStore): ModelOption[] {
  return store.profiles.map((profile) => ({
    id: profile.id,
    name: profile.name,
    description: `${PROVIDER_LABELS[profile.config.provider]} · ${profile.config.model}`,
    keywords: [profile.config.provider, profile.config.baseUrl, profile.config.model],
  }));
}

function createApiProfileId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `profile-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function initialApiProfileStore(settings: ProviderConfig): ApiProfileStore {
  const config = pickApiConnectionConfig(settings);
  return {
    version: 1,
    activeId: "default",
    profiles: [{ id: "default", name: defaultApiProfileName(config), config }],
  };
}

function normalizeApiConnectionConfig(
  value: unknown,
  fallback: ApiConnectionConfig,
): ApiConnectionConfig {
  const candidate = value && typeof value === "object" && !Array.isArray(value)
    ? value as Partial<ApiConnectionConfig>
    : {};
  const provider = API_PROVIDERS.includes(candidate.provider as ProviderKind)
    ? candidate.provider as ProviderKind
    : fallback.provider;
  const finiteNumber = (next: unknown, previous: number) =>
    typeof next === "number" && Number.isFinite(next) ? next : previous;
  const stringValue = (next: unknown, previous: string) =>
    typeof next === "string" ? next : previous;
  const reasoningEffort = REASONING_EFFORTS.includes(candidate.reasoningEffort as ReasoningEffort)
    ? candidate.reasoningEffort as ReasoningEffort
    : fallback.reasoningEffort;
  const reasoningProtocol = REASONING_PROTOCOLS.includes(candidate.reasoningProtocol as ReasoningProtocol)
    ? candidate.reasoningProtocol as ReasoningProtocol
    : fallback.reasoningProtocol;

  return {
    provider,
    baseUrl: stringValue(candidate.baseUrl, fallback.baseUrl),
    apiKey: stringValue(candidate.apiKey, fallback.apiKey),
    model: stringValue(candidate.model, fallback.model),
    models: normalizeModelList(candidate.models, stringValue(candidate.model, fallback.model)),
    temperature: finiteNumber(candidate.temperature, fallback.temperature),
    maxTokens: finiteNumber(candidate.maxTokens, fallback.maxTokens),
    contextWindowManual: typeof candidate.contextWindowManual === "boolean"
      ? candidate.contextWindowManual
      : Boolean(fallback.contextWindowManual),
    contextWindow: Math.max(
      1024,
      (() => {
        const modelName = stringValue(candidate.model, fallback.model);
        const saved = finiteNumber(candidate.contextWindow, 0);
        const manual = typeof candidate.contextWindowManual === "boolean"
          ? candidate.contextWindowManual
          : Boolean(fallback.contextWindowManual);
        if (manual && saved >= 1024) return Math.floor(saved);
        if (saved >= 1024) return Math.floor(saved);
        const fallbackSaved = finiteNumber(fallback.contextWindow, 0);
        if (fallbackSaved >= 1024) return Math.floor(fallbackSaved);
        return inferContextWindow(modelName);
      })(),
    ),
    limitOutputTokens: typeof candidate.limitOutputTokens === "boolean"
      ? candidate.limitOutputTokens
      : false,
    stream: typeof candidate.stream === "boolean" ? candidate.stream : fallback.stream,
    anthropicVersion: stringValue(candidate.anthropicVersion, fallback.anthropicVersion),
    headersJson: stringValue(candidate.headersJson, fallback.headersJson),
    reasoningEffort,
    reasoningProtocol,
  };
}

function parseApiProfileStore(value: string | null, legacySettings: ProviderConfig): ApiProfileStore {
  const fallbackStore = initialApiProfileStore(legacySettings);
  if (!value) return fallbackStore;

  try {
    const parsed = JSON.parse(value) as Partial<ApiProfileStore>;
    if (parsed.version !== 1 || !Array.isArray(parsed.profiles)) return fallbackStore;

    const fallbackConfig = pickApiConnectionConfig(legacySettings);
    const seenIds = new Set<string>();
    const profiles = parsed.profiles.flatMap((item, index): ApiProfile[] => {
      if (!item || typeof item !== "object") return [];
      const raw = item as Partial<ApiProfile>;
      const id = typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim()
        : `recovered-${index + 1}`;
      if (seenIds.has(id)) return [];
      seenIds.add(id);
      const config = normalizeApiConnectionConfig(raw.config, fallbackConfig);
      const name = typeof raw.name === "string" && raw.name.trim()
        ? raw.name.trim()
        : defaultApiProfileName(config);
      return [{ id, name, config }];
    });

    if (!profiles.length) return fallbackStore;
    const requestedActiveId = typeof parsed.activeId === "string" ? parsed.activeId : "";
    const activeId = profiles.some((profile) => profile.id === requestedActiveId)
      ? requestedActiveId
      : profiles[0].id;
    return { version: 1, activeId, profiles };
  } catch {
    return fallbackStore;
  }
}

function persistApiProfileStore(store: ApiProfileStore, settings: ProviderConfig) {
  localStorage.setItem(API_PROFILES_KEY, JSON.stringify(store));
  // Keep the original settings key as a current-settings mirror so existing
  // installations and older app builds can still read the active connection.
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function normalizeProviderConfig(config: ProviderConfig) {
  return {
    provider: config.provider,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    temperature: Number(config.temperature),
    maxTokens: config.limitOutputTokens && Number(config.maxTokens) > 0
      ? Number(config.maxTokens)
      : undefined,
    // Older saved profiles may not contain this field. Streaming is the
    // default; only an explicit false should disable it.
    stream: config.stream !== false,
    anthropicVersion: config.anthropicVersion,
    headers: safeJsonHeaders(config.headersJson),
    reasoningEffort: REASONING_EFFORTS.includes(config.reasoningEffort)
      ? config.reasoningEffort
      : "none",
    reasoningProtocol: REASONING_PROTOCOLS.includes(config.reasoningProtocol)
      ? config.reasoningProtocol
      : "auto",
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

type TokenUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
};

type AppStreamUpdate =
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "usage"; usage: TokenUsage }
  | { type: "search-started" }
  | { type: "search-results"; results: WebSearchResult[] }
  | { type: "tool-call"; id: string; name: string; arguments: Record<string, unknown> }
  | { type: "tool-result"; id: string; name: string; ok: boolean; result: unknown };

function parseAppSSEFrame(frame: string): AppStreamUpdate | undefined {
  const event = frame.match(/^event:\s*(.+)$/m)?.[1]?.trim();
  const data = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (!event || !data) return undefined;
  const json = JSON.parse(data);
  if (event === "delta") {
    return { type: "delta", text: String(json.text ?? "") };
  }
  if (event === "reasoning") {
    return { type: "reasoning", text: String(json.text ?? "") };
  }
  if (event === "usage") {
    const usage = json.usage && typeof json.usage === "object" ? json.usage as TokenUsage : undefined;
    if (!usage) return undefined;
    return { type: "usage", usage };
  }
  if (event === "search_started") {
    return { type: "search-started" };
  }
  if (event === "search_results" && Array.isArray(json.results)) {
    return { type: "search-results", results: json.results as WebSearchResult[] };
  }
  if (event === "tool_call") {
    return {
      type: "tool-call",
      id: String(json.id ?? `tool-${Date.now()}`),
      name: String(json.name ?? "tool"),
      arguments: (json.arguments && typeof json.arguments === "object")
        ? json.arguments as Record<string, unknown>
        : {},
    };
  }
  if (event === "tool_result") {
    return {
      type: "tool-result",
      id: String(json.id ?? `tool-${Date.now()}`),
      name: String(json.name ?? "tool"),
      ok: json.ok !== false,
      result: json.result,
    };
  }
  if (event === "error") throw new Error(String(json.message ?? "模型请求失败"));
  return undefined;
}

async function* iterateAppSSE(response: Response): AsyncGenerator<AppStreamUpdate> {
  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    let message = errorText;
    try {
      const payload = JSON.parse(errorText);
      message = String(payload?.error ?? payload?.message ?? errorText);
    } catch {
      // Keep the original response body when it is not JSON.
    }
    throw new Error(message || `${response.status} ${response.statusText}`);
  }
  if (!response.body) throw new Error("浏览器没有收到可读响应流");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      const update = parseAppSSEFrame(frame);
      if (update) yield update;
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    const update = parseAppSSEFrame(buffer);
    if (update) yield update;
  }
}

async function readAppSSE(
  response: Response,
  onUpdate: (update: AppStreamUpdate) => void,
) {
  for await (const update of iterateAppSSE(response)) {
    onUpdate(update);
  }
}

async function* streamAppResponse(response: Response): AsyncGenerator<{
  content: ThreadAssistantMessagePart[];
  metadata?: {
    steps?: Array<{ usage: { inputTokens: number; outputTokens: number } }>;
    custom?: Record<string, unknown>;
  };
}> {
  let text = "";
  let reasoning = "";
  let statusText = "";
  let sources: WebSearchResult[] = [];
  let usage: TokenUsage | null = null;
  const toolOrder: string[] = [];
  const tools = new Map<
    string,
    {
      id: string;
      name: string;
      arguments: Record<string, unknown>;
      result?: unknown;
      isError?: boolean;
    }
  >();

  for await (const update of iterateAppSSE(response)) {
    if (update.type === "delta") {
      text += update.text;
      statusText = "";
    } else if (update.type === "reasoning") {
      reasoning += update.text;
    } else if (update.type === "usage") {
      usage = update.usage;
    } else if (update.type === "search-started") {
      statusText = "正在联网搜索…";
    } else if (update.type === "tool-call") {
      if (!tools.has(update.id)) toolOrder.push(update.id);
      tools.set(update.id, {
        id: update.id,
        name: update.name,
        arguments: update.arguments,
      });
      statusText = "";
    } else if (update.type === "tool-result") {
      const current = tools.get(update.id);
      if (!current) toolOrder.push(update.id);
      tools.set(update.id, {
        id: update.id,
        name: current?.name ?? update.name,
        arguments: current?.arguments ?? {},
        result: update.result,
        isError: !update.ok,
      });
      statusText = "";
    } else {
      sources = update.results;
      statusText = `已找到 ${sources.length} 个网页来源，正在整理回答…`;
    }

    const toolParts: ToolCallMessagePart[] = toolOrder.map((id) => {
      const tool = tools.get(id)!;
      const argsText = JSON.stringify(tool.arguments);
      const args = JSON.parse(argsText) as ToolCallMessagePart["args"];
      if (Object.prototype.hasOwnProperty.call(tool, "result")) {
        return {
          type: "tool-call",
          toolCallId: tool.id,
          toolName: tool.name,
          args,
          argsText,
          result: tool.result as ToolCallMessagePart["result"],
          isError: tool.isError,
        };
      }
      return {
        type: "tool-call",
        toolCallId: tool.id,
        toolName: tool.name,
        args,
        argsText,
      };
    });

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

    const stepUsage = usage
      && typeof usage.inputTokens === "number"
      && typeof usage.outputTokens === "number"
      ? {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
        }
      : undefined;
    yield {
      content: [
        ...(reasoning
          ? [{ type: "reasoning" as const, text: reasoning }]
          : []),
        ...toolParts,
        ...(text || statusText
          ? [{ type: "text" as const, text: text || statusText }]
          : []),
        ...(text ? sourceParts : []),
      ],
      ...(usage
        ? {
            metadata: {
              ...(stepUsage ? { steps: [{ usage: stepUsage }] } : {}),
              custom: { usage },
            },
          }
        : {}),
    };
  }

  if (!text && !reasoning && sources.length) {
    yield {
      content: [
        ...toolOrder.map((id): ToolCallMessagePart => {
          const tool = tools.get(id)!;
          const argsText = JSON.stringify(tool.arguments);
          const args = JSON.parse(argsText) as ToolCallMessagePart["args"];
          if (Object.prototype.hasOwnProperty.call(tool, "result")) {
            return {
              type: "tool-call",
              toolCallId: tool.id,
              toolName: tool.name,
              args,
              argsText,
              result: tool.result as ToolCallMessagePart["result"],
              isError: tool.isError,
            };
          }
          return {
            type: "tool-call",
            toolCallId: tool.id,
            toolName: tool.name,
            args,
            argsText,
          };
        }),
        ...sources.map((source, index) => ({
          type: "source" as const,
          sourceType: "url" as const,
          id: source.id || `web-search-${index + 1}`,
          url: source.url,
          title: `[${index + 1}] ${source.title}`,
        })),
      ],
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

function useStudyChatAdapter(settings: ProviderConfig, agentEnabled: boolean): ChatModelAdapter {
  const settingsRef = useRef(settings);
  const agentEnabledRef = useRef(agentEnabled);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  useEffect(() => {
    agentEnabledRef.current = agentEnabled;
  }, [agentEnabled]);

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
            agent: {
              enabled: agentEnabledRef.current,
              maxToolCalls: 24,
            },
          }),
          signal: options.abortSignal,
        });
        yield* streamAppResponse(response);
      },
    }),
    [],
  );
}

function buildStudyTaskQuote(title: string, description: string, prompt: string) {
  return [
    "```study-task",
    `title: ${title}`,
    `description: ${description}`,
    prompt,
    "```",
  ].join("\n");
}

function EmptyThread() {
  const thread = useThreadRuntime();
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

  const applyStarter = (title: string, description: string, prompt: string) => {
    try {
      thread.composer.setQuote({
        text: buildStudyTaskQuote(title, description, prompt),
        messageId: `study-task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      });
      // Keep the input empty so the user fills the actual topic after the task card.
      thread.composer.setText("");
    } catch {
      thread.composer.setText(prompt);
    }
  };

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
            <button
              key={title}
              type="button"
              className="group flex min-h-20 items-center gap-3 rounded-2xl border border-slate-200/80 bg-white/80 p-3.5 text-left shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all duration-200 hover:-translate-y-0.5 hover:border-blue-200 hover:bg-white hover:shadow-[0_12px_28px_-18px_rgba(37,99,235,0.35)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-blue-100"
              aria-label={`${title}：${description}`}
              onClick={() => applyStarter(title, description, prompt)}
            >
              <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl transition-colors ${toneClasses[tone]}`}>
                <Icon size={19} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-slate-800">{title}</span>
                <span className="mt-0.5 block text-xs leading-5 text-slate-500">{description}</span>
              </span>
              <ChevronRight size={16} className="shrink-0 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-500" />
            </button>
          ))}
        </div>
      </div>
    </ThreadPrimitive.Empty>
  );
}

function LeftHistorySidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  // Keep the sidebar out of the main layout flow so collapsing it does not
  // reflow the chat viewport. Desktop and mobile both use an overlay drawer.

  return (
    <>
      {open && (
        <Button
          variant="ghost"
          type="button"
          aria-label="关闭会话列表"
          onClick={onClose}
          className="fixed inset-0 z-40 h-auto rounded-none bg-slate-950/20 p-0 backdrop-blur-[1px] hover:bg-slate-950/20"
        />
      )}
      <aside
        aria-hidden={!open}
        inert={!open}
        className={`fixed inset-y-0 left-0 z-50 flex h-full w-[17.5rem] shrink-0 flex-col border-r border-slate-200/80 bg-slate-50/98 p-3 shadow-2xl shadow-slate-950/15 backdrop-blur-xl transition-transform duration-200 ease-out ${open ? "translate-x-0" : "-translate-x-full"}`}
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
            className="size-9 rounded-lg text-slate-500 hover:bg-slate-200/70"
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

function countContextEntries(contextText: string) {
  return contextText
    .split(/\n\n+/)
    .map((entry) => entry.trim())
    .filter((entry) => /^\d+\.\s/.test(entry))
    .length;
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
                content: `你是学习辅导助手。用户从主对话打开了侧边聊天。

下面是主对话上下文（不可见系统资料，请据此理解问题，不要机械复述）：
${context}

如果用户输入区还有“引用片段”，请优先围绕该片段回答，并同时参考上面的主对话上下文。`,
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
  const ids = normalizeModelList(settings.models, settings.model);
  if (sideModel.trim() && !ids.includes(sideModel.trim())) ids.push(sideModel.trim());
  return ids.map((id) => ({
    id,
    name: id,
    description: id === settings.model ? "主聊天当前模型" : undefined,
    efforts: REASONING_EFFORT_OPTIONS,
  }));
}

function SideChat({ open, setOpen, pendingQuote, contextText, settings, reasoningEffort, onReasoningEffortChange, onQuoteInjected, onNewSession }: {
  open: boolean;
  setOpen: (open: boolean) => void;
  pendingQuote: PendingSideQuote | null;
  contextText: string;
  settings: ProviderConfig;
  reasoningEffort: ReasoningEffort;
  onReasoningEffortChange: (effort: ReasoningEffort) => void;
  onQuoteInjected: (id: string) => void;
  onNewSession?: () => void;
}) {
  const [sideModel, setSideModel] = useState("");
  const sideModelOptions = useMemo(() => getSideModelOptions(settings, sideModel), [settings, sideModel]);
  const adapter = useSideChatAdapter(settings, sideModel, contextText);
  const historyAdapter = useMemo(() => createHistoryAdapter(SIDE_THREAD_HISTORY_KEY), []);
  const runtime = useLocalRuntime(adapter, { adapters: { history: historyAdapter } });
  const contextEntryCount = useMemo(() => countContextEntries(contextText), [contextText]);
  const trimmedContext = contextText.trim();

  useEffect(() => {
    if (!pendingQuote) return;
    const frame = requestAnimationFrame(() => {
      runtime.thread.composer.setQuote({
        text: pendingQuote.text,
        messageId: pendingQuote.id,
      });
      if (pendingQuote.draftText?.trim()) {
        runtime.thread.composer.setText(pendingQuote.draftText.trim());
      }
      onQuoteInjected(pendingQuote.id);
    });
    return () => cancelAnimationFrame(frame);
  }, [onQuoteInjected, pendingQuote, runtime]);
  const SideComposerModelSelector = () => (
    <ModelSelector
      models={sideModelOptions}
      value={sideModel.trim() || settings.model}
      onValueChange={(model) => setSideModel(model === settings.model ? "" : model)}
      effort={reasoningEffort}
      onEffortChange={(effort) => {
        if (REASONING_EFFORTS.includes(effort as ReasoningEffort)) {
          onReasoningEffortChange(effort as ReasoningEffort);
        }
      }}
      searchable
      variant="ghost"
      size="sm"
      align="end"
      className="max-w-44 rounded-full px-2"
      contentClassName="z-[90]"
    />
  );

  // Load the persisted side-chat model choice once. Side history is cleared
  // only by the explicit "新建" action.
  useEffect(() => {
    setSideModel(localStorage.getItem(SIDE_MODEL_KEY) || "");
  }, []);

  useEffect(() => {
    localStorage.setItem(SIDE_MODEL_KEY, sideModel);
  }, [sideModel]);

  if (!open) return null;

  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-hidden bg-white">
      <div className="flex min-h-16 items-center justify-between gap-2 border-b border-slate-200/80 bg-white/90 px-4 py-2.5 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
            <PanelRightOpen size={18} />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900">学习支线</h2>
            <p className="truncate text-[11px] text-slate-500">
              {trimmedContext
                ? `主对话上下文已注入 · ${contextEntryCount || "若干"} 段`
                : "可继续追问，或从主对话再次引用"}
            </p>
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

      {trimmedContext && (
        <div className="border-b border-indigo-100 bg-indigo-50/50 px-4 py-2.5 text-xs">
          <Collapsible>
            <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 text-left outline-none">
              <span className="flex min-w-0 items-center gap-1.5 font-medium text-indigo-700">
                <BookOpen size={12} className="shrink-0" />
                <span className="truncate">
                  主对话上下文已注入
                  {contextEntryCount > 0 ? ` · ${contextEntryCount} 段` : ""}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1 text-[11px] font-normal text-indigo-500">
                预览
                <ChevronRight className="size-3 transition-transform group-data-panel-open:rotate-90" />
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-2 max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-indigo-100 bg-white/90 px-3 py-2 leading-5 text-slate-600">
              {trimmedContext}
            </CollapsibleContent>
          </Collapsible>
        </div>
      )}

      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <AssistantRuntimeProvider runtime={runtime}>
          <Thread
            contextWindow={getEffectiveContextWindow(settings, sideModel.trim() || settings.model)}
            components={{ Welcome: SideWelcome }}
            enableSelectionToolbar
            composerExtras={<WebSearchToggle />}
            modelSelector={<SideComposerModelSelector />}
          />
        </AssistantRuntimeProvider>
      </div>
    </div>
  );
}

function SettingsSidePanel({
  open,
  setOpen,
  settings,
  profileStore,
  onActivateProfile,
  onCreateProfile,
  onDeleteProfile,
  onSaveProfile,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  settings: ProviderConfig;
  profileStore: ApiProfileStore;
  onActivateProfile: (id: string) => void;
  onCreateProfile: () => void;
  onDeleteProfile: (id: string) => void;
  onSaveProfile: (next: ProviderConfig, name: string) => void;
}) {
  const [draft, setDraft] = useState(settings);
  const activeProfile = profileStore.profiles.find(
    (profile) => profile.id === profileStore.activeId,
  ) ?? profileStore.profiles[0];
  const [profileName, setProfileName] = useState(activeProfile?.name ?? "");
  const [newModelName, setNewModelName] = useState("");
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [availableModelQuery, setAvailableModelQuery] = useState("");
  const [modelsFetchState, setModelsFetchState] = useState<{
    status: "idle" | "loading" | "success" | "error";
    message: string;
  }>({ status: "idle", message: "" });
  const [formError, setFormError] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [testState, setTestState] = useState<{
    status: "idle" | "testing" | "success" | "error";
    message: string;
  }>({ status: "idle", message: "" });
  const profileOptions = useMemo(() => getApiProfileOptions(profileStore), [profileStore]);

  useEffect(() => {
    setDraft({
      ...settings,
      models: normalizeModelList(settings.models, settings.model),
    });
    setProfileName(activeProfile?.name ?? "");
    setNewModelName("");
    setAvailableModels([]);
    setAvailableModelQuery("");
    setModelsFetchState({ status: "idle", message: "" });
    setFormError(null);
    setShowApiKey(false);
    setTestState({ status: "idle", message: "" });
  }, [settings, open, profileStore.activeId, activeProfile?.name]);

  useEffect(() => {
    setAvailableModels([]);
    setAvailableModelQuery("");
    setModelsFetchState({ status: "idle", message: "" });
  }, [draft.baseUrl, draft.provider]);

  const filteredAvailableModels = useMemo(() => {
    const query = availableModelQuery.trim().toLowerCase();
    if (!query) return availableModels;
    return availableModels.filter((model) => model.toLowerCase().includes(query));
  }, [availableModelQuery, availableModels]);

  const addModel = () => {
    const model = newModelName.trim();
    if (!model) {
      setFormError("请输入要添加的模型名称");
      return;
    }
    const models = normalizeModelList(draft.models, draft.model);
    const existing = models.find((item) => item.toLowerCase() === model.toLowerCase());
    const nextModel = existing ?? model;
    setDraft((previous) => ({
      ...previous,
      model: nextModel,
      models: existing ? models : [...models, model],
      contextWindow: withInferredContextWindow(
        {
          model: nextModel,
          contextWindow: previous.contextWindow,
          contextWindowManual: previous.contextWindowManual,
        },
        previous.model,
        { forceInfer: nextModel !== previous.model && previous.contextWindowManual !== true },
      ),
      contextWindowManual: previous.contextWindowManual,
    }));
    setNewModelName("");
    setFormError(existing ? "该模型已经存在，已切换为当前模型" : null);
  };

  const addAvailableModel = (model: string) => {
    const normalized = model.trim();
    if (!normalized) return;
    const existing = draft.models.find(
      (item) => item.toLowerCase() === normalized.toLowerCase(),
    );
    if (existing) {
      setFormError("该模型已经在已管理模型中");
      return;
    }
    setDraft((previous) => {
      const nextModel = previous.model || normalized;
      return {
        ...previous,
        model: nextModel,
        models: [...normalizeModelList(previous.models, previous.model), normalized],
        contextWindow: withInferredContextWindow(
          {
            model: nextModel,
            contextWindow: previous.contextWindow,
            contextWindowManual: previous.contextWindowManual,
          },
          previous.model,
          { forceInfer: nextModel !== previous.model && previous.contextWindowManual !== true },
        ),
        contextWindowManual: previous.contextWindowManual,
      };
    });
    setFormError(null);
  };

  const fetchAvailableModels = async () => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const baseUrl = draft.baseUrl.trim().replace(/\/+$/, "");
      if (!baseUrl) throw new Error("请先填写 Base URL");
      const headers = safeJsonHeaders(draft.headersJson);
      setFormError(null);
      setModelsFetchState({ status: "loading", message: "正在从 /models 获取模型列表…" });
      const controller = new AbortController();
      timeoutId = setTimeout(() => controller.abort(), 25_000);
      const response = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: draft.provider,
          baseUrl,
          apiKey: draft.apiKey,
          anthropicVersion: draft.anthropicVersion,
          headers,
        }),
        signal: controller.signal,
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(String(json?.error ?? `获取模型列表失败：HTTP ${response.status}`));
      }
      const models = Array.isArray(json?.models)
        ? json.models.filter((model: unknown): model is string => typeof model === "string" && Boolean(model.trim()))
        : [];
      if (!models.length) throw new Error("服务没有返回可识别的模型名称");
      setAvailableModels(models);
      setAvailableModelQuery("");
      setModelsFetchState({
        status: "success",
        message: `已获取 ${models.length} 个候选模型，请手动选择添加。`,
      });
    } catch (error) {
      const message = error instanceof Error && error.name === "AbortError"
        ? "获取模型列表超时，请检查 Base URL 和服务状态"
        : error instanceof Error
          ? error.message
          : "获取模型列表失败";
      setAvailableModels([]);
      setModelsFetchState({ status: "error", message });
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
  };

  const selectModel = (model: string) => {
    setDraft((previous) => ({
      ...previous,
      model,
      contextWindow: withInferredContextWindow(
        {
          model,
          contextWindow: previous.contextWindow,
          contextWindowManual: previous.contextWindowManual,
        },
        previous.model,
        { forceInfer: model !== previous.model && previous.contextWindowManual !== true },
      ),
      contextWindowManual: previous.contextWindowManual,
    }));
    setFormError(null);
  };

  const removeModel = (model: string) => {
    setDraft((previous) => {
      const models = previous.models.filter((item) => item !== model);
      const nextModel = previous.model === model
        ? models[0] ?? ""
        : previous.model;
      return { ...previous, model: nextModel, models };
    });
    setFormError(null);
  };

  const normalizeApiDraft = () => {
    if (!draft.baseUrl.trim()) throw new Error("请填写 Base URL");
    if (!draft.model.trim()) throw new Error("请填写当前模型名称");
    const models = normalizeModelList(draft.models, draft.model);
    if (!models.length) throw new Error("请至少填写一个模型名称");
    if (!Number.isFinite(draft.temperature) || draft.temperature < 0 || draft.temperature > 2) {
      throw new Error("Temperature 需要在 0 到 2 之间");
    }
    if (draft.limitOutputTokens && (!Number.isFinite(draft.maxTokens) || draft.maxTokens < 1)) {
      throw new Error("启用输出限制时，最大输出 tokens 必须大于 0");
    }
    safeJsonHeaders(draft.headersJson);
    if (!Number.isFinite(draft.contextWindow) || draft.contextWindow < 1024) {
      throw new Error("上下文窗口至少需要 1024 tokens");
    }
    return {
      ...draft,
      baseUrl: draft.baseUrl.trim().replace(/\/+$/, ""),
      model: draft.model.trim(),
      models,
      contextWindow: Math.floor(Number(draft.contextWindow)),
      contextWindowManual: draft.contextWindowManual === true,
    };
  };

  const save = () => {
    try {
      const normalized = normalizeApiDraft();
      if (!profileName.trim()) throw new Error("请填写配置名称");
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
      setFormError(null);
      onSaveProfile(normalized, profileName.trim());
      setOpen(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "设置内容无效");
    }
  };

  const testConnection = async () => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const normalized = normalizeApiDraft();
      setFormError(null);
      setTestState({ status: "testing", message: "正在连接模型服务…" });
      const controller = new AbortController();
      timeoutId = setTimeout(() => controller.abort(), 20_000);
      const config = {
        ...normalizeProviderConfig(normalized),
        maxTokens: Math.max(16, Math.min(normalized.maxTokens, 64)),
        stream: false,
      };
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          config,
          messages: [{ role: "user", content: "这是连接测试。请只回复 OK。" }],
        }),
        signal: controller.signal,
      });
      let responseText = "";
      await readAppSSE(response, (update) => {
        if (update.type === "delta") responseText += update.text;
      });
      if (!responseText.trim()) {
        throw new Error("服务已响应，但没有返回可识别的文本");
      }
      const preview = responseText.trim().replace(/\s+/g, " ").slice(0, 80);
      setTestState({ status: "success", message: `连接成功：${preview}` });
    } catch (error) {
      const message = error instanceof Error && error.name === "AbortError"
        ? "连接超时，请确认服务地址和端口可访问"
        : error instanceof Error
          ? error.message
          : "连接测试失败";
      setTestState({ status: "error", message });
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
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
          <div className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">配置方案</div>
          <div className="space-y-3 rounded-2xl border border-slate-200/80 bg-slate-50/60 p-3">
            <label className="settings-field">
              <span>已保存的 API 配置</span>
              <ModelSelector
                models={profileOptions}
                value={profileStore.activeId}
                onValueChange={onActivateProfile}
                registerModelContext={false}
                searchable={profileOptions.length > 5}
                variant="outline"
                size="default"
                align="start"
                className="w-full justify-between rounded-lg border-slate-200 bg-white"
                contentClassName="z-[100]"
              />
            </label>

            <label className="settings-field">
              <span>配置名称</span>
              <Input
                className="settings-input bg-white"
                value={profileName}
                maxLength={80}
                placeholder="例如：本地 Qwen Responses"
                onChange={(event) => setProfileName(event.target.value)}
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="outline"
                size="sm"
                type="button"
                className="h-9 rounded-xl border-slate-200 bg-white text-xs text-slate-600"
                onClick={onCreateProfile}
              >
                <Copy size={14} /> 新建副本
              </Button>
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={profileStore.profiles.length <= 1}
                className="h-9 rounded-xl border-red-100 bg-white text-xs text-red-600 hover:bg-red-50 hover:text-red-700 disabled:text-slate-300"
                onClick={() => {
                  if (profileStore.profiles.length <= 1) return;
                  if (window.confirm(`确定删除配置“${activeProfile?.name ?? "当前配置"}”吗？`)) {
                    onDeleteProfile(profileStore.activeId);
                  }
                }}
              >
                <Trash2 size={14} /> 删除配置
              </Button>
            </div>
          </div>
        </section>

        <section className="mt-7">
          <div className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">连接配置</div>
          <div className="space-y-4">
            <label className="settings-field">
              <span>API 类型</span>
              <ModelSelector
                models={PROVIDER_OPTIONS}
                value={draft.provider}
                onValueChange={(value) => {
                  const provider = value as ProviderKind;
                  setDraft((prev) => ({
                    ...prev,
                    provider,
                  }));
                }}
                registerModelContext={false}
                searchable={false}
                variant="outline"
                size="default"
                align="start"
                className="h-10 w-full justify-between rounded-lg border-slate-200 bg-white"
                contentClassName="z-[110]"
              />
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

            <div className="settings-field">
              <span>模型管理</span>
              <div className="flex gap-2">
                <Input
                  className="settings-input flex-1"
                  placeholder="输入模型名称，例如 Qwen3.6-35b-a3b-nvfp4"
                  value={newModelName}
                  onChange={(event) => setNewModelName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addModel();
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={!newModelName.trim()}
                  className="h-10 shrink-0 rounded-lg bg-white"
                  onClick={addModel}
                >
                  <Plus size={14} /> 添加并选中
                </Button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 rounded-lg bg-white"
                  disabled={modelsFetchState.status === "loading" || !draft.baseUrl.trim()}
                  onClick={fetchAvailableModels}
                >
                  <RotateCcw
                    size={14}
                    className={modelsFetchState.status === "loading" ? "animate-spin" : undefined}
                  />
                  {modelsFetchState.status === "loading" ? "获取中…" : "从 /models 获取"}
                </Button>
                <span className="text-[11px] leading-5 text-slate-400">
                  只读取候选列表，不会自动加入或覆盖当前模型。
                </span>
              </div>
              {modelsFetchState.message && (
                <div
                  className={cn(
                    "mt-2 rounded-lg border px-2.5 py-2 text-[11px] leading-5",
                    modelsFetchState.status === "error"
                      ? "border-red-200 bg-red-50 text-red-700"
                      : modelsFetchState.status === "success"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : "border-blue-100 bg-blue-50 text-blue-700",
                  )}
                >
                  {modelsFetchState.message}
                </div>
              )}
              {availableModels.length > 0 && (
                <div className="mt-2 overflow-hidden rounded-xl border border-blue-100 bg-blue-50/30">
                  <div className="border-b border-blue-100 bg-white/80 p-2">
                    <Input
                      className="h-9 bg-white text-xs"
                      placeholder={`搜索 ${availableModels.length} 个候选模型`}
                      value={availableModelQuery}
                      onChange={(event) => setAvailableModelQuery(event.target.value)}
                    />
                  </div>
                  <div className="max-h-56 space-y-1 overflow-y-auto p-2">
                    {filteredAvailableModels.length === 0 ? (
                      <div className="px-2 py-4 text-center text-xs text-slate-400">
                        没有匹配的候选模型
                      </div>
                    ) : (
                      filteredAvailableModels.slice(0, 250).map((model) => {
                        const added = draft.models.some(
                          (item) => item.toLowerCase() === model.toLowerCase(),
                        );
                        return (
                          <div
                            key={model}
                            className="flex items-center gap-2 rounded-lg bg-white px-2.5 py-2 shadow-sm shadow-slate-900/[0.03]"
                          >
                            <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-700" title={model}>
                              {model}
                            </span>
                            <Button
                              type="button"
                              variant={added ? "ghost" : "outline"}
                              size="sm"
                              disabled={added}
                              className={cn(
                                "h-7 rounded-md px-2 text-[11px]",
                                added && "text-emerald-600 opacity-100",
                              )}
                              onClick={() => addAvailableModel(model)}
                            >
                              {added ? "已添加" : "添加"}
                            </Button>
                          </div>
                        );
                      })
                    )}
                  </div>
                  {filteredAvailableModels.length > 250 && (
                    <div className="border-t border-blue-100 bg-white/70 px-3 py-2 text-[10px] text-slate-400">
                      当前仅显示前 250 项，请使用搜索框缩小范围。
                    </div>
                  )}
                </div>
              )}
              <div className="mt-2 space-y-1.5 rounded-xl border border-slate-200 bg-white p-2">
                {draft.models.length === 0 ? (
                  <div className="px-2 py-3 text-xs text-slate-400">
                    暂无模型，请先添加一个模型名称。
                  </div>
                ) : (
                  draft.models.map((model) => {
                    const selected = model === draft.model;
                    return (
                      <div
                        key={model}
                        className={cn(
                          "flex items-center gap-2 rounded-lg border px-2.5 py-2",
                          selected
                            ? "border-blue-200 bg-blue-50/70"
                            : "border-transparent hover:bg-slate-50",
                        )}
                      >
                        <button
                          type="button"
                          className="min-w-0 flex-1 truncate text-left text-xs font-medium text-slate-700"
                          title={model}
                          onClick={() => selectModel(model)}
                        >
                          {model}
                        </button>
                        {selected ? (
                          <span className="shrink-0 rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-medium text-blue-700">
                            当前
                          </span>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 rounded-md px-2 text-[11px] text-slate-500"
                            onClick={() => selectModel(model)}
                          >
                            设为当前
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          disabled={draft.models.length <= 1}
                          className="text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-30"
                          title={`删除 ${model}`}
                          aria-label={`删除 ${model}`}
                          onClick={() => removeModel(model)}
                        >
                          <Trash2 size={13} />
                        </Button>
                      </div>
                    );
                  })
                )}
              </div>
              <span className="text-[11px] font-normal leading-5 text-slate-400">
                手动输入会添加并设为当前模型；从 /models 获取的候选需要逐个添加。最后还需点击底部“保存设置”。
              </span>
            </div>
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
              <ModelSelector
                models={SEARCH_PROVIDER_OPTIONS}
                value={draft.webSearchProvider}
                onValueChange={(value) => {
                  const provider = value as WebSearchProvider;
                  setDraft((previous) => ({
                    ...previous,
                    webSearchProvider: provider,
                    webSearchBaseUrl: SEARCH_PROVIDER_DEFAULT_URLS[provider],
                  }));
                }}
                registerModelContext={false}
                searchable={false}
                variant="outline"
                size="default"
                align="start"
                className="h-10 w-full justify-between rounded-lg border-slate-200 bg-white"
                contentClassName="z-[110]"
              />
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
            <div className="settings-field">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <span className="block">限制最大输出长度</span>
                  <span className="mt-0.5 block text-[11px] font-normal leading-5 text-slate-400">
                    {draft.provider === "anthropic"
                      ? "Anthropic 接口必须有上限；关闭时使用 8192 tokens。"
                      : "默认关闭，不主动发送长度字段，由模型服务自行决定。"}
                  </span>
                </div>
                <Switch
                  checked={draft.limitOutputTokens}
                  onCheckedChange={(checked) => setDraft((previous) => ({
                    ...previous,
                    limitOutputTokens: checked,
                  }))}
                />
              </div>
              {draft.limitOutputTokens && (
                <Input
                  className="settings-input mt-2"
                  type="number"
                  min="1"
                  value={draft.maxTokens}
                  onChange={(event) => setDraft((previous) => ({
                    ...previous,
                    maxTokens: Number(event.target.value),
                  }))}
                  aria-label="最大输出 tokens"
                />
              )}
            </div>
            <label className="settings-field">
              <span>上下文窗口 tokens</span>
              <Input
                className="settings-input"
                type="number"
                min="1024"
                step="1024"
                value={draft.contextWindow}
                onChange={(event) => setDraft((previous) => ({
                  ...previous,
                  contextWindow: Number(event.target.value),
                  contextWindowManual: true,
                }))}
                aria-label="上下文窗口 tokens"
              />
              <span className="text-[11px] font-normal leading-5 text-slate-400">
                切换模型时会自动推断；手动填写后点底部“保存设置”才会生效。仅用于显示占用，不会截断消息。
              </span>
              <button
                type="button"
                className="mt-1 text-left text-[11px] font-medium text-blue-600 hover:text-blue-700"
                onClick={() => setDraft((previous) => ({
                  ...previous,
                  contextWindow: inferContextWindow(previous.model),
                  contextWindowManual: false,
                }))}
              >
                按当前模型重新推断：{inferContextWindow(draft.model).toLocaleString()} tokens
              </button>
              <span className="mt-1 block text-[11px] leading-5 text-slate-400">
                当前：{draft.contextWindowManual ? "手动覆盖" : "自动推断"} · 保存后生效
              </span>
            </label>
          </div>

          {draft.provider === "anthropic" && (
            <label className="settings-field mt-4">
              <span>Anthropic-Version</span>
              <Input className="settings-input" value={draft.anthropicVersion} onChange={(e) => setDraft((prev) => ({ ...prev, anthropicVersion: e.target.value }))} />
            </label>
          )}

          {draft.provider === "openai-chat" && (
            <label className="settings-field mt-4">
              <span>思考参数协议</span>
              <ModelSelector
                models={REASONING_PROTOCOL_OPTIONS}
                value={draft.reasoningProtocol}
                onValueChange={(value) => setDraft((previous) => ({
                  ...previous,
                  reasoningProtocol: value as ReasoningProtocol,
                }))}
                registerModelContext={false}
                searchable={false}
                variant="outline"
                size="default"
                align="start"
                className="h-10 w-full justify-between rounded-lg border-slate-200 bg-white"
                contentClassName="z-[110]"
              />
              <span className="text-[11px] font-normal leading-5 text-slate-400">
                第三方 Chat Completions 服务实现不完全一致；“自动”会按地址和模型名选择，并在参数不支持时回退。
              </span>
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
        {testState.message && (
          <div
            role="status"
            className={`mt-4 rounded-xl border px-3 py-2.5 text-xs leading-5 ${
              testState.status === "success"
                ? "border-emerald-100 bg-emerald-50 text-emerald-700"
                : testState.status === "error"
                  ? "border-red-100 bg-red-50 text-red-700"
                  : "border-blue-100 bg-blue-50 text-blue-700"
            }`}
          >
            {testState.message}
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2 border-t border-slate-200/80 bg-white p-4">
        <Button
          variant="outline"
          size="lg"
          className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50"
          onClick={() => {
            setDraft(DEFAULT_SETTINGS);
            setFormError(null);
            setTestState({ status: "idle", message: "" });
          }}
          type="button"
          title="恢复默认设置"
        >
          <RotateCcw size={15} />
          默认
        </Button>
        <Button
          variant="outline"
          size="lg"
          className="h-11 rounded-xl border-blue-100 px-3 text-sm font-medium text-blue-700 hover:bg-blue-50"
          onClick={testConnection}
          disabled={testState.status === "testing"}
          type="button"
        >
          <CircleHelp size={15} />
          {testState.status === "testing" ? "测试中…" : "测试连接"}
        </Button>
        <Button size="lg" disabled={testState.status === "testing"} className="h-11 min-w-32 flex-1 rounded-xl bg-blue-600 px-4 font-semibold text-white shadow-md shadow-blue-600/20 hover:bg-blue-700" onClick={save} type="button">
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
  const [profileStore, setProfileStore] = useState<ApiProfileStore>(() =>
    initialApiProfileStore(DEFAULT_SETTINGS),
  );
  const [sideMode, setSideMode] = useState<SideMode>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState(false);
  const [codeAgentEnabled, setCodeAgentEnabled] = useState(false);
  const [openCodeLocation, setOpenCodeLocation] = useState<CodeLocation | null>(null);
  const [sideContextText, setSideContextText] = useState("");
  const [pendingSideQuote, setPendingSideQuote] = useState<PendingSideQuote | null>(null);
  const [sideResetTick, setSideResetTick] = useState(0);
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(DEFAULT_SETTINGS.reasoningEffort);

  useEffect(() => {
    const legacySettings = parseSettings(localStorage.getItem(SETTINGS_KEY));
    const loadedProfiles = parseApiProfileStore(
      localStorage.getItem(API_PROFILES_KEY),
      legacySettings,
    );
    const activeProfile = loadedProfiles.profiles.find(
      (profile) => profile.id === loadedProfiles.activeId,
    ) ?? loadedProfiles.profiles[0];
    const loaded = applyApiConnectionConfig(legacySettings, activeProfile.config);
    setProfileStore(loadedProfiles);
    setSettings(loaded);
    persistApiProfileStore(loadedProfiles, loaded);

    const savedEffort = localStorage.getItem(REASONING_EFFORT_KEY);
    if (REASONING_EFFORTS.includes(savedEffort as ReasoningEffort)) {
      setReasoningEffort(savedEffort as ReasoningEffort);
    } else if (REASONING_EFFORTS.includes(loaded.reasoningEffort)) {
      setReasoningEffort(loaded.reasoningEffort);
    }

    const savedHistoryOpen = localStorage.getItem(HISTORY_OPEN_KEY);
    if (savedHistoryOpen === "0" || savedHistoryOpen === "false") {
      setHistoryOpen(false);
    } else if (savedHistoryOpen === "1" || savedHistoryOpen === "true") {
      setHistoryOpen(true);
    }

    setWorkspaceMode(localStorage.getItem(WORKSPACE_MODE_KEY) === "1");
    setCodeAgentEnabled(localStorage.getItem(CODE_AGENT_KEY) === "1");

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

  useEffect(() => {
    localStorage.setItem(REASONING_EFFORT_KEY, reasoningEffort);
  }, [reasoningEffort]);

  useEffect(() => {
    localStorage.setItem(HISTORY_OPEN_KEY, historyOpen ? "1" : "0");
  }, [historyOpen]);

  useEffect(() => {
    localStorage.setItem(WORKSPACE_MODE_KEY, workspaceMode ? "1" : "0");
  }, [workspaceMode]);

  useEffect(() => {
    localStorage.setItem(CODE_AGENT_KEY, codeAgentEnabled ? "1" : "0");
  }, [codeAgentEnabled]);

  const setReasoningEffortValue = useCallback((effort: ReasoningEffort) => {
    setReasoningEffort(effort);
    setSettings((previous) => {
      const next = { ...previous, reasoningEffort: effort };
      setProfileStore((store) => {
        const nextStore: ApiProfileStore = {
          ...store,
          profiles: store.profiles.map((profile) =>
            profile.id === store.activeId
              ? { ...profile, config: { ...profile.config, reasoningEffort: effort } }
              : profile,
          ),
        };
        persistApiProfileStore(nextStore, next);
        return nextStore;
      });
      return next;
    });
  }, []);

  const changeSideMode = useCallback((nextMode: SideMode) => {
    setSideMode(nextMode);
  }, []);

  const markSideQuoteInjected = useCallback((id: string) => {
    setPendingSideQuote((current) => current?.id === id ? null : current);
  }, []);

  const resetSideModelForConnectionChange = () => {
    localStorage.removeItem(SIDE_MODEL_KEY);
    setSideResetTick((tick) => tick + 1);
  };

  const activateApiProfile = (id: string) => {
    if (id === profileStore.activeId) return;
    const profile = profileStore.profiles.find((item) => item.id === id);
    if (!profile) return;
    const nextStore = { ...profileStore, activeId: id };
    const nextSettings = applyApiConnectionConfig(settings, profile.config);
    setProfileStore(nextStore);
    setSettings(nextSettings);
    setReasoningEffort(nextSettings.reasoningEffort);
    persistApiProfileStore(nextStore, nextSettings);
    resetSideModelForConnectionChange();
  };

  const createApiProfile = () => {
    const activeProfile = profileStore.profiles.find(
      (profile) => profile.id === profileStore.activeId,
    );
    const id = createApiProfileId();
    const config = pickApiConnectionConfig(settings);
    const baseName = activeProfile?.name || defaultApiProfileName(config);
    const profile: ApiProfile = {
      id,
      name: `${baseName} 副本`,
      config,
    };
    const nextStore: ApiProfileStore = {
      version: 1,
      activeId: id,
      profiles: [...profileStore.profiles, profile],
    };
    setProfileStore(nextStore);
    persistApiProfileStore(nextStore, settings);
    resetSideModelForConnectionChange();
  };

  const deleteApiProfile = (id: string) => {
    if (profileStore.profiles.length <= 1) return;
    const deletedIndex = profileStore.profiles.findIndex((profile) => profile.id === id);
    if (deletedIndex < 0) return;
    const profiles = profileStore.profiles.filter((profile) => profile.id !== id);
    const nextActive = profiles[Math.min(deletedIndex, profiles.length - 1)];
    const nextStore: ApiProfileStore = {
      version: 1,
      activeId: nextActive.id,
      profiles,
    };
    const nextSettings = applyApiConnectionConfig(settings, nextActive.config);
    setProfileStore(nextStore);
    setSettings(nextSettings);
    setReasoningEffort(nextSettings.reasoningEffort);
    persistApiProfileStore(nextStore, nextSettings);
    resetSideModelForConnectionChange();
  };

  const saveActiveApiProfile = (nextSettings: ProviderConfig, name: string) => {
    const profiles = profileStore.profiles.map((profile) =>
      profile.id === profileStore.activeId
        ? { ...profile, name, config: pickApiConnectionConfig(nextSettings) }
        : profile,
    );
    const nextStore: ApiProfileStore = { ...profileStore, profiles };
    setProfileStore(nextStore);
    setSettings(nextSettings);
    setReasoningEffort(nextSettings.reasoningEffort);
    persistApiProfileStore(nextStore, nextSettings);
    resetSideModelForConnectionChange();
  };

  const adapter = useStudyChatAdapter(settings, codeAgentEnabled);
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
  const apiProfileOptions = useMemo(() => getApiProfileOptions(profileStore), [profileStore]);
  const setMainModel = (model: string) => {
    const models = normalizeModelList(settings.models, model);
    const contextWindow = withInferredContextWindow(
      {
        model,
        contextWindow: settings.contextWindow,
        contextWindowManual: settings.contextWindowManual,
      },
      settings.model,
      // Keep manual overrides; otherwise refresh for the new model.
      { forceInfer: !settings.contextWindowManual },
    );
    const next = {
      ...settings,
      model,
      models,
      contextWindow,
      // Keep the manual flag as-is so user overrides survive model switches.
      contextWindowManual: settings.contextWindowManual,
    };
    const nextStore: ApiProfileStore = {
      ...profileStore,
      profiles: profileStore.profiles.map((profile) =>
        profile.id === profileStore.activeId
          ? {
              ...profile,
              config: {
                ...profile.config,
                model,
                models,
                contextWindow,
                contextWindowManual: settings.contextWindowManual,
              },
            }
          : profile,
      ),
    };
    setProfileStore(nextStore);
    setSettings(next);
    persistApiProfileStore(nextStore, next);
  };

  const askInSide = (text: string) => {
    setSideContextText(formatThreadContext(runtime.thread.getState().messages));
    setPendingSideQuote({
      id: `main-quote-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text,
    });
    changeSideMode("chat");
  };

  const addWorkspaceContextToMain = (content: string) => {
    try {
      runtime.thread.composer.setQuote({
        text: content,
        messageId: `workspace-quote-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      });
    } catch {
      void navigator.clipboard?.writeText(content);
      window.alert("无法添加工作区引用，内容已复制到剪贴板。");
    }
  };

  const askCodeFromEditor = (payload: CodeSelectionPayload) => {
    const card = [
      "```code-context",
      `file: ${payload.path}`,
      `lines: ${payload.startLine}-${payload.endLine}`,
      `language: ${payload.language}`,
      payload.content,
      "```",
    ].join("\n");
    const prompt = payload.prompt?.trim();
    // Auto-send only when user clicked "解释"; otherwise just stage into main composer.
    const autoSend = Boolean(prompt);
    const content = prompt ? `${prompt}\n\n${card}` : card;

    try {
      const composer = (runtime as any)?.thread?.composer;
      if (composer?.setText) {
        composer.setText(content);
        if (autoSend && typeof composer.send === "function") {
          composer.send();
        }
      } else {
        void navigator.clipboard?.writeText(content);
        window.alert(autoSend ? "已复制代码问题，请粘贴到主聊天发送。" : "已复制代码卡片，请粘贴到主聊天输入框。");
      }
    } catch {
      window.alert("无法填入主聊天输入框，请手动粘贴代码上下文。");
    }
  };

  const newSideSession = () => {
    if (typeof window !== "undefined") {
      localStorage.removeItem(SIDE_THREAD_HISTORY_KEY);
    }
    setSideContextText("");
    setPendingSideQuote(null);
    setSideResetTick((tick) => tick + 1);
  };

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div className="flex h-[100dvh] overflow-hidden bg-slate-50">
        <LeftHistorySidebar open={historyOpen} onClose={() => setHistoryOpen(false)} />
        <AssistantSidebar
          open={sideMode !== null}
          onClose={() => changeSideMode(null)}
          assistant={
            <div className="h-full w-full min-w-0 overflow-hidden">
              <div
                className={cn("h-full w-full", sideMode !== "chat" && "hidden")}
                aria-hidden={sideMode !== "chat"}
              >
                <SideChat
                  key={sideResetTick}
                  open
                  setOpen={(open) => changeSideMode(open ? "chat" : null)}
                  pendingQuote={pendingSideQuote}
                  contextText={sideContextText}
                  settings={settings}
                  reasoningEffort={reasoningEffort}
                  onReasoningEffortChange={setReasoningEffortValue}
                  onQuoteInjected={markSideQuoteInjected}
                  onNewSession={newSideSession}
                />
              </div>
              <div
                className={cn("h-full w-full", sideMode !== "settings" && "hidden")}
                aria-hidden={sideMode !== "settings"}
              >
                <SettingsSidePanel
                  open={sideMode === "settings"}
                  setOpen={(open) => changeSideMode(open ? "settings" : null)}
                  settings={settings}
                  profileStore={profileStore}
                  onActivateProfile={activateApiProfile}
                  onCreateProfile={createApiProfile}
                  onDeleteProfile={deleteApiProfile}
                  onSaveProfile={saveActiveApiProfile}
                />
              </div>
            </div>
          }
        >
        <main className="relative flex h-full min-w-0 flex-1 flex-col bg-white">
          <header className="relative z-20 flex min-h-16 items-center justify-between gap-2 border-b border-slate-200/70 bg-white/85 px-2.5 py-2 backdrop-blur-xl sm:px-4">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <Button
                variant="ghost"
                size="icon"
                className="size-9 rounded-xl text-slate-600"
                type="button"
                title={historyOpen ? "收起会话列表" : "展开会话列表"}
                aria-label={historyOpen ? "收起会话列表" : "展开会话列表"}
                aria-pressed={historyOpen}
                onClick={() => setHistoryOpen((open) => !open)}
              >
                {historyOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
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
              <ModelSelector
                models={apiProfileOptions}
                value={profileStore.activeId}
                onValueChange={activateApiProfile}
                registerModelContext={false}
                searchable={apiProfileOptions.length > 5}
                variant="ghost"
                size="sm"
                align="end"
                className="hidden max-w-48 justify-between rounded-full px-2 text-slate-600 md:flex"
                contentClassName="z-[90]"
              />
              <Button
                variant={workspaceMode ? "secondary" : "ghost"}
                size="sm"
                className={`h-9 rounded-xl px-2.5 sm:px-3 ${workspaceMode ? "bg-indigo-50 text-indigo-700 hover:bg-indigo-100" : "text-slate-600 hover:bg-slate-100"}`}
                type="button"
                title={workspaceMode ? "退出代码学习模式" : "进入代码学习模式"}
                aria-label={workspaceMode ? "退出代码学习模式" : "进入代码学习模式"}
                aria-pressed={workspaceMode}
                onClick={() => setWorkspaceMode((value) => !value)}
              >
                <Code2 size={15} /> <span className="hidden sm:inline">代码学习</span>
              </Button>
              {workspaceMode && (
                <Button
                  variant={codeAgentEnabled ? "secondary" : "ghost"}
                  size="sm"
                  className={`h-9 rounded-xl px-2.5 sm:px-3 ${codeAgentEnabled ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100" : "text-slate-600 hover:bg-slate-100"}`}
                  type="button"
                  title={codeAgentEnabled ? "关闭只读 Agent" : "开启只读 Agent"}
                  aria-label={codeAgentEnabled ? "关闭只读 Agent" : "开启只读 Agent"}
                  aria-pressed={codeAgentEnabled}
                  onClick={() => setCodeAgentEnabled((value) => !value)}
                >
                  <BrainCircuit size={15} /> <span className="hidden sm:inline">只读Agent</span>
                </Button>
              )}
              <ClearMainButton />
              <Button
                variant={sideMode === "chat" ? "secondary" : "ghost"}
                size="sm"
                className={`h-9 rounded-xl px-2.5 sm:px-3 ${sideMode === "chat" ? "bg-blue-50 text-blue-700 hover:bg-blue-100" : "text-slate-600 hover:bg-slate-100"}`}
                type="button"
                title="侧边聊天"
                aria-label="侧边聊天"
                onClick={() => changeSideMode(sideMode === "chat" ? null : "chat")}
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
                onClick={() => changeSideMode(sideMode === "settings" ? null : "settings")}
              >
                <Settings size={15} /> <span className="hidden sm:inline">设置</span>
              </Button>
            </div>
          </header>

          <div className="study-thread-surface flex min-h-0 flex-1 flex-col overflow-hidden">
            {workspaceMode ? (
              <CodeLearningShell
                onAskCode={askCodeFromEditor}
                onAddWorkspaceContext={addWorkspaceContextToMain}
                openRequest={openCodeLocation}
                chat={
                  <Thread
                    contextWindow={getEffectiveContextWindow(settings)}
                    onAskSide={askInSide}
                    onOpenCode={setOpenCodeLocation}
                    components={{ Welcome: EmptyThread }}
                    composerExtras={<WebSearchToggle />}
                    modelSelector={
                      <ModelSelector
                        models={mainModelOptions}
                        value={settings.model}
                        onValueChange={setMainModel}
                        effort={reasoningEffort}
                        onEffortChange={(effort) => {
                          if (REASONING_EFFORTS.includes(effort as ReasoningEffort)) {
                            setReasoningEffortValue(effort as ReasoningEffort);
                          }
                        }}
                        searchable
                        size="sm"
                        variant="ghost"
                        align="end"
                        className="max-w-36 justify-between rounded-full px-2 text-slate-600 sm:max-w-44"
                        contentClassName="z-[90]"
                      />
                    }
                  />
                }
              />
            ) : (
              <Thread
                contextWindow={getEffectiveContextWindow(settings)}
                onAskSide={askInSide}
                components={{ Welcome: EmptyThread }}
                composerExtras={<WebSearchToggle />}
                modelSelector={
                  <ModelSelector
                    models={mainModelOptions}
                    value={settings.model}
                    onValueChange={setMainModel}
                    effort={reasoningEffort}
                    onEffortChange={(effort) => {
                      if (REASONING_EFFORTS.includes(effort as ReasoningEffort)) {
                        setReasoningEffortValue(effort as ReasoningEffort);
                      }
                    }}
                    searchable
                    size="sm"
                    variant="ghost"
                    align="end"
                    className="max-w-36 justify-between rounded-full px-2 text-slate-600 sm:max-w-44"
                    contentClassName="z-[90]"
                  />
                }
              />
            )}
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




