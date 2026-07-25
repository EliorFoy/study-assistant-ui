import { NextRequest } from "next/server";

import {
  formatSearchContext,
  searchWeb,
  type WebSearchConfig,
} from "@/lib/web-search";
import {
  executeReadOnlyTool,
  loadWorkspaceConfig,
  type ReadOnlyToolCall,
  type ReadOnlyToolName,
} from "@/lib/workspace";

export const runtime = "nodejs";

type ProviderKind = "openai-chat" | "openai-responses" | "anthropic";
type ReasoningEffort = "none" | "low" | "medium" | "high";
type ReasoningProtocol = "auto" | "openai" | "chat-template" | "disabled";

type StreamChunk =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "usage"; usage: TokenUsage };

type TokenUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
};

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

type ProviderConfig = {
  provider: ProviderKind;
  baseUrl: string;
  apiKey?: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  anthropicVersion?: string;
  headers?: Record<string, string>;
  reasoningEffort?: ReasoningEffort;
  reasoningProtocol?: ReasoningProtocol;
};

type ChatRequest = {
  config: ProviderConfig;
  messages: ChatMessage[];
  search?: WebSearchConfig;
  agent?: {
    enabled?: boolean;
    maxToolCalls?: number;
  };
};

const encoder = new TextEncoder();
const MAX_AGENT_TOOL_CALLS = 32;
const PROVIDER_TIMEOUT_MS = 120_000;

const READ_ONLY_TOOL_NAMES = new Set<ReadOnlyToolName>([
  "list_dir",
  "read_file",
  "search_text",
  "get_workspace_info",
]);

function sse(event: string, data: unknown) {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function normalizeBaseUrl(url: string, fallback: string) {
  const raw = (url || fallback).trim().replace(/\/+$/, "");
  return raw || fallback;
}

function endpoint(baseUrl: string, suffix: string) {
  const base = baseUrl.replace(/\/+$/, "");
  const cleanSuffix = suffix.replace(/^\/+/, "");
  if (base.endsWith(`/${cleanSuffix}`)) return base;
  return `${base}/${cleanSuffix}`;
}

function parseHeaders(headers?: Record<string, string>) {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.trim() && value.trim()) out[key.trim()] = value.trim();
  }
  return out;
}

function openAIHeaders(config: ProviderConfig) {
  return {
    "Content-Type": "application/json",
    ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
    ...parseHeaders(config.headers),
  };
}

function anthropicHeaders(config: ProviderConfig) {
  return {
    "Content-Type": "application/json",
    ...(config.apiKey ? { "x-api-key": config.apiKey } : {}),
    "anthropic-version": config.anthropicVersion || "2023-06-01",
    ...parseHeaders(config.headers),
  };
}

function splitSystem(messages: ChatMessage[]) {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n")
    .trim();
  const chat = messages.filter((m) => m.role !== "system");
  return { system, chat };
}

async function readError(res: Response) {
  const text = await res.text().catch(() => "");
  if (!text) return `${res.status} ${res.statusText}`;
  try {
    const json = JSON.parse(text);
    return json?.error?.message || json?.message || text;
  } catch {
    return text.slice(0, 1000);
  }
}

function parseSSEFrame(frame: string) {
  const dataLines = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart());
  if (!dataLines.length) return undefined;
  const data = dataLines.join("\n").trim();
  if (!data || data === "[DONE]") return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

function providerStreamError(json: any) {
  const error = json?.error ?? json?.response?.error;
  if (error) {
    if (typeof error === "string") return error;
    if (typeof error?.message === "string") return error.message;
    return JSON.stringify(error);
  }
  if (json?.type === "response.failed") return "模型响应失败";
  if (json?.type === "error") return String(json?.message ?? "模型流返回错误");
  return "";
}

async function* iterateSSE(res: Response) {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      const json = parseSSEFrame(frame);
      if (!json) continue;
      const error = providerStreamError(json);
      if (error) throw new Error(error);
      yield json;
    }
  }

  buffer += decoder.decode();
  const json = parseSSEFrame(buffer);
  if (json) {
    const error = providerStreamError(json);
    if (error) throw new Error(error);
    yield json;
  }
}

async function fetchProvider(url: string, init: RequestInit, kind: ProviderKind) {
  let res: Response;
  const timeoutSignal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
  const requestSignal = init.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;
  try {
    res = await fetch(url, { ...init, signal: requestSignal });
  } catch (error) {
    if (timeoutSignal.aborted && !init.signal?.aborted) {
      throw new Error(`${kind} 请求 ${url} 超时（${PROVIDER_TIMEOUT_MS / 1000} 秒）。上游模型没有及时返回响应，请检查模型名称、服务负载或 API 网关。`);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${kind} 请求 ${url} 失败：${message}`);
  }
  if (!res.ok) {
    const detail = await readError(res);
    const hint =
      kind === "openai-responses" && res.status === 404
        ? " 该地址可能不支持 Responses；请检查 API 类型是否误选为 OpenAI Chat。"
        : kind === "openai-chat" && res.status === 404
          ? " 该地址可能不支持 Chat Completions；若是本地 Responses 端口请改用 OpenAI Responses。"
          : "";
    throw new Error(`${kind} 请求 ${url} 失败（${res.status}）。${detail}${hint}`);
  }
  return res;
}

function extractOpenAIChatDelta(json: any) {
  const choice = json?.choices?.[0];
  const delta = choice?.delta?.content ?? choice?.text;
  if (Array.isArray(delta)) {
    return delta.map((part: any) => (typeof part === "string" ? part : part?.text ?? "")).join("");
  }
  return typeof delta === "string" ? delta : "";
}

function asTokenCount(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function normalizeTokenUsage(value: unknown): TokenUsage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const inputTokens = asTokenCount(
    record.inputTokens
      ?? record.input_tokens
      ?? record.promptTokens
      ?? record.prompt_tokens,
  );
  const outputTokens = asTokenCount(
    record.outputTokens
      ?? record.output_tokens
      ?? record.completionTokens
      ?? record.completion_tokens,
  );
  const reasoningTokens = asTokenCount(
    record.reasoningTokens
      ?? record.reasoning_tokens
      ?? (record.completion_tokens_details as Record<string, unknown> | undefined)?.reasoning_tokens
      ?? (record.output_tokens_details as Record<string, unknown> | undefined)?.reasoning_tokens,
  );
  const cachedInputTokens = asTokenCount(
    record.cachedInputTokens
      ?? record.cached_input_tokens
      ?? (record.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens
      ?? (record.input_tokens_details as Record<string, unknown> | undefined)?.cached_tokens,
  );
  const totalTokens = asTokenCount(
    record.totalTokens
      ?? record.total_tokens
      ?? ((inputTokens !== undefined && outputTokens !== undefined)
        ? inputTokens + outputTokens
        : undefined),
  );
  if (
    inputTokens === undefined
    && outputTokens === undefined
    && totalTokens === undefined
    && reasoningTokens === undefined
    && cachedInputTokens === undefined
  ) {
    return null;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
  };
}

function extractProviderUsage(json: any): TokenUsage | null {
  return normalizeTokenUsage(json?.usage)
    ?? normalizeTokenUsage(json?.response?.usage)
    ?? normalizeTokenUsage(json?.message?.usage)
    ?? normalizeTokenUsage(json?.delta?.usage)
    ?? null;
}

function extractResponsesChunk(json: any): StreamChunk | null {
  if (json?.type === "response.output_text.delta" && typeof json.delta === "string") {
    return { type: "text", text: json.delta };
  }
  if (json?.type === "response.refusal.delta" && typeof json.delta === "string") {
    return { type: "text", text: json.delta };
  }
  return null;
}

function extractAnthropicChunk(json: any): StreamChunk | null {
  if (json?.type === "content_block_delta" && json?.delta?.type === "text_delta") {
    return { type: "text", text: String(json.delta.text ?? "") };
  }
  if (json?.type === "content_block_delta" && json?.delta?.type === "thinking_delta") {
    return { type: "reasoning", text: String(json.delta.thinking ?? "") };
  }
  return null;
}

function normalizeReasoningEffort(value: unknown): ReasoningEffort {
  if (value === "low" || value === "medium" || value === "high" || value === "none") {
    return value;
  }
  return "none";
}

function normalizeReasoningProtocol(value: unknown): ReasoningProtocol {
  if (value === "openai" || value === "chat-template" || value === "disabled" || value === "auto") {
    return value;
  }
  return "auto";
}

function inferReasoningProtocol(config: ProviderConfig): Exclude<ReasoningProtocol, "auto"> {
  const configured = normalizeReasoningProtocol(config.reasoningProtocol);
  if (configured !== "auto") return configured;

  const fingerprint = `${config.baseUrl || ""} ${config.model || ""}`.toLowerCase();
  // Qwen/vLLM and most local OpenAI-compatible gateways expose thinking through
  // the tokenizer chat template rather than OpenAI's reasoning_effort field.
  if (
    /qwen|vllm|ollama|lmstudio|llama\.cpp|llamacpp|localhost|127\.0\.0\.1|0\.0\.0\.0/.test(fingerprint)
  ) {
    return "chat-template";
  }
  return "openai";
}

function applyOpenAIResponsesReasoning(body: Record<string, unknown>, effort: ReasoningEffort) {
  if (effort !== "none") body.reasoning = { effort };
}

function applyAnthropicReasoning(body: Record<string, unknown>, effort: ReasoningEffort) {
  if (effort === "none") return;
  const budgets: Record<Exclude<ReasoningEffort, "none">, number> = {
    low: 1024,
    medium: 4096,
    high: 8192,
  };
  body.thinking = {
    type: "enabled",
    budget_tokens: budgets[effort],
  };
}

function isUnsupportedRequestParameter(error: unknown) {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    message.includes("reasoning_effort") ||
    message.includes("chat_template_kwargs") ||
    message.includes("enable_thinking") ||
    message.includes("max_tokens") ||
    message.includes("max_completion_tokens") ||
    message.includes("temperature") ||
    message.includes("unknown field") ||
    message.includes("unknown parameter") ||
    message.includes("unsupported parameter") ||
    message.includes("extra inputs are not permitted") ||
    message.includes("unrecognized request argument") ||
    message.includes("unexpected keyword") ||
    message.includes("stream_options") ||
    message.includes("include_usage")
  );
}

function buildOpenAIChatBodies(
  baseBody: Record<string, unknown>,
  effort: ReasoningEffort,
  maxTokens: number | undefined,
  protocol: Exclude<ReasoningProtocol, "auto">,
) {
  const generationBases: Array<Record<string, unknown>> = [{ ...baseBody }];
  if (Object.prototype.hasOwnProperty.call(baseBody, "temperature")) {
    const withoutTemperature = { ...baseBody };
    delete withoutTemperature.temperature;
    generationBases.push(withoutTemperature);
  }
  const tokenVariants: Array<Record<string, unknown>> = generationBases.flatMap((generationBase) =>
    maxTokens && maxTokens > 0
      ? [
          { ...generationBase, max_tokens: maxTokens },
          { ...generationBase, max_completion_tokens: maxTokens },
          { ...generationBase },
        ]
      : [{ ...generationBase }],
  );

  const reasoningVariants: Array<Record<string, unknown>> = protocol === "disabled"
    ? [{}]
    : protocol === "openai"
      ? (effort === "none" ? [{}] : [{ reasoning_effort: effort }, {}])
      : (effort === "none"
        ? [{ chat_template_kwargs: { enable_thinking: false } }, {}]
        : [
            { chat_template_kwargs: { enable_thinking: true, reasoning_effort: effort } },
            { chat_template_kwargs: { enable_thinking: true } },
            {},
          ]);

  const seen = new Set<string>();
  return tokenVariants.flatMap((tokenBody) =>
    reasoningVariants.flatMap((reasoningBody) => {
      const body = { ...tokenBody, ...reasoningBody };
      const key = JSON.stringify(body);
      if (seen.has(key)) return [];
      seen.add(key);
      return [body];
    }),
  );
}

async function fetchOpenAIChatCompatible(
  base: string,
  config: ProviderConfig,
  baseBody: Record<string, unknown>,
  effort: ReasoningEffort,
  signal: AbortSignal,
) {
  const bodies = buildOpenAIChatBodies(
    baseBody,
    effort,
    config.maxTokens,
    inferReasoningProtocol(config),
  );
  let lastError: unknown;
  for (let index = 0; index < bodies.length; index += 1) {
    try {
      return await fetchProvider(endpoint(base, "chat/completions"), {
        method: "POST",
        headers: openAIHeaders(config),
        body: JSON.stringify(bodies[index]),
        signal,
      }, "openai-chat");
    } catch (error) {
      lastError = error;
      if (!isUnsupportedRequestParameter(error) || index === bodies.length - 1) {
        throw error;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Chat Completions 请求失败");
}


function extractResponseText(json: any) {
  if (typeof json?.output_text === "string") return json.output_text;
  const output = json?.output;
  if (!Array.isArray(output)) return "";
  return output
    .flatMap((item: any) => (Array.isArray(item?.content) ? item.content : []))
    .map((part: any) => part?.text ?? part?.transcript ?? part?.refusal ?? "")
    .join("");
}

function extractResponseReasoning(json: any) {
  const output = json?.output;
  if (!Array.isArray(output)) return "";
  return output
    .filter((item: any) => item?.type === "reasoning")
    .flatMap((item: any) => (Array.isArray(item?.content) ? item.content : []))
    .map((part: any) => part?.text ?? "")
    .join("");
}

function extractOpenAIChatReasoning(json: any) {
  const message = json?.choices?.[0]?.message ?? {};
  const candidates = [
    message.reasoning,
    message.reasoning_content,
    message.reasoning_text,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate;
  }
  return "";
}

function extractThinkMarkup(text: string) {
  const reasoning: string[] = [];
  const visible = text.replace(/<think>([\s\S]*?)<\/think>/gi, (_, content: string) => {
    reasoning.push(content);
    return "";
  });
  return { reasoning: reasoning.join(""), text: visible };
}

function partialTokenSuffixLength(value: string, token: string) {
  const max = Math.min(value.length, token.length - 1);
  for (let length = max; length > 0; length -= 1) {
    if (token.startsWith(value.slice(-length))) return length;
  }
  return 0;
}

function drainThinkMarkup(
  state: { buffer: string; inside: boolean },
  incoming: string,
  flush = false,
) {
  state.buffer += incoming;
  const chunks: StreamChunk[] = [];
  const open = "<think>";
  const close = "</think>";

  while (state.buffer) {
    const token = state.inside ? close : open;
    const match = state.buffer.toLowerCase().indexOf(token);
    if (match >= 0) {
      const content = state.buffer.slice(0, match);
      if (content) chunks.push({ type: state.inside ? "reasoning" : "text", text: content });
      state.buffer = state.buffer.slice(match + token.length);
      state.inside = !state.inside;
      continue;
    }

    if (flush) {
      chunks.push({ type: state.inside ? "reasoning" : "text", text: state.buffer });
      state.buffer = "";
      break;
    }

    const keep = partialTokenSuffixLength(state.buffer.toLowerCase(), token);
    const safeLength = state.buffer.length - keep;
    if (safeLength > 0) {
      chunks.push({
        type: state.inside ? "reasoning" : "text",
        text: state.buffer.slice(0, safeLength),
      });
      state.buffer = state.buffer.slice(safeLength);
    }
    break;
  }

  return chunks;
}

async function* callOpenAIChat(
  config: ProviderConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
  options?: { forceNonStream?: boolean; continuationDepth?: number },
): AsyncGenerator<StreamChunk> {
  const base = normalizeBaseUrl(config.baseUrl, "https://api.openai.com/v1");
  const { system, chat } = splitSystem(messages);
  const effort = normalizeReasoningEffort(config.reasoningEffort);
  const stream = options?.forceNonStream ? false : config.stream !== false;
  const continuationDepth = options?.continuationDepth ?? 0;
  const baseBody: Record<string, unknown> = {
    model: config.model,
    messages: system ? [{ role: "system" as const, content: system }, ...chat] : chat,
    temperature: config.temperature,
    stream,
  };
  if (stream) {
    // Best-effort: many OpenAI-compatible gateways only return stream usage
    // when include_usage is requested. Unsupported fields are retried away.
    baseBody.stream_options = { include_usage: true };
  }
  const res = await fetchOpenAIChatCompatible(
    base,
    config,
    baseBody,
    effort,
    signal,
  );

  if (stream) {
    const thinkState = { buffer: "", inside: false };
    let warnedByLength = false;
    let generatedText = "";
    let usage: TokenUsage | null = null;
    for await (const json of iterateSSE(res)) {
      const delta = extractOpenAIChatDelta(json);
      if (delta) {
        generatedText += delta;
        for (const chunk of drainThinkMarkup(thinkState, delta)) yield chunk;
      }
      const choiceDelta = json?.choices?.[0]?.delta;
      const streamingReasoning = [
        choiceDelta?.reasoning,
        choiceDelta?.reasoning_content,
        choiceDelta?.reasoning_text,
      ].find((value: unknown) => typeof value === "string" && value.trim());
      if (typeof streamingReasoning === "string") {
        yield { type: "reasoning", text: streamingReasoning } satisfies StreamChunk;
      }
      const nextUsage = extractProviderUsage(json);
      if (nextUsage) usage = nextUsage;
      const finishReason = json?.choices?.[0]?.finish_reason;
      if (finishReason === "length") {
        warnedByLength = true;
      }
    }
    if (usage) yield { type: "usage", usage } satisfies StreamChunk;
    for (const chunk of drainThinkMarkup(thinkState, "", true)) yield chunk;
    if (warnedByLength && continuationDepth < 1 && generatedText.trim()) {
      yield* callOpenAIChat(
        config,
        [
          ...messages,
          { role: "assistant", content: generatedText },
          { role: "user", content: "请从刚才中断的位置继续完成回答，不要重复已经输出的内容。" },
        ],
        signal,
        { forceNonStream: true, continuationDepth: continuationDepth + 1 },
      );
    } else if (warnedByLength) {
      yield {
        type: "text",
        text: "\n\n> ⚠️ 上游模型因输出长度限制停止生成。已保留当前内容；可关闭本应用的长度限制或提高服务自身的输出上限后重试。",
      } satisfies StreamChunk;
    }
  } else {
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content;
    const reasoning = extractOpenAIChatReasoning(json);
    if (reasoning) yield { type: "reasoning", text: reasoning } satisfies StreamChunk;
    const rawText = Array.isArray(content)
      ? content.map((part: any) => (typeof part === "string" ? part : part?.text ?? "")).join("")
      : content ?? "";
    const markup = extractThinkMarkup(String(rawText));
    if (markup.reasoning) yield { type: "reasoning", text: markup.reasoning } satisfies StreamChunk;
    if (markup.text) yield { type: "text", text: markup.text } satisfies StreamChunk;
    const usage = extractProviderUsage(json);
    if (usage) yield { type: "usage", usage } satisfies StreamChunk;
    if (json?.choices?.[0]?.finish_reason === "length") {
      if (continuationDepth < 1 && markup.text.trim()) {
        yield* callOpenAIChat(
          config,
          [
            ...messages,
            { role: "assistant", content: markup.text },
            { role: "user", content: "请从刚才中断的位置继续完成回答，不要重复已经输出的内容。" },
          ],
          signal,
          { forceNonStream: true, continuationDepth: continuationDepth + 1 },
        );
      } else {
        yield {
          type: "text",
          text: "\n\n> ⚠️ 上游模型因输出长度限制停止生成。已保留当前内容；可关闭本应用的长度限制或提高服务自身的输出上限后重试。",
        } satisfies StreamChunk;
      }
    }
  }
}

async function* callOpenAIResponses(
  config: ProviderConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
  options?: { forceNonStream?: boolean },
): AsyncGenerator<StreamChunk> {
  const base = normalizeBaseUrl(config.baseUrl, "https://api.openai.com/v1");
  const { system, chat } = splitSystem(messages);
  const effort = normalizeReasoningEffort(config.reasoningEffort);
  const stream = options?.forceNonStream ? false : config.stream !== false;
  const body: Record<string, unknown> = {
    model: config.model,
    input: chat.map((m) => ({ role: m.role, content: m.content })),
    temperature: config.temperature,
    stream,
  };
  if (config.maxTokens && config.maxTokens > 0) body.max_output_tokens = config.maxTokens;
  if (system) body.instructions = system;
  applyOpenAIResponsesReasoning(body, effort);

  const res = await fetchProvider(endpoint(base, "responses"), {
    method: "POST",
    headers: openAIHeaders(config),
    body: JSON.stringify(body),
    signal,
  }, "openai-responses");

  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (stream && contentType.includes("text/event-stream")) {
    let emittedText = false;
    let emittedReasoning = false;
    let completedText = "";
    let completedReasoning = "";
    let incompleteReason = "";
    for await (const json of iterateSSE(res)) {
      if (
        json?.type === "response.reasoning_text.delta" &&
        typeof json.delta === "string" &&
        json.delta
      ) {
        emittedReasoning = true;
        yield { type: "reasoning", text: json.delta } satisfies StreamChunk;
      } else if (
        json?.type === "response.output_text.delta" ||
        json?.type === "response.refusal.delta"
      ) {
        const chunk = extractResponsesChunk(json);
        if (chunk?.type === "text" && chunk.text) {
          emittedText = true;
          yield chunk;
        }
      }
      if (json?.type === "response.completed" || json?.type === "response.incomplete") {
        completedText = extractResponseText(json.response);
        completedReasoning = extractResponseReasoning(json.response);
        if (json?.type === "response.incomplete") {
          incompleteReason = String(json?.response?.incomplete_details?.reason || "unknown");
        }
      }
    }
    if (!emittedReasoning && completedReasoning) {
      yield { type: "reasoning", text: completedReasoning } satisfies StreamChunk;
    }
    if (!emittedText && completedText) {
      yield { type: "text", text: completedText } satisfies StreamChunk;
    } else if (!emittedText && !emittedReasoning && !completedReasoning) {
      throw new Error("OpenAI Responses 上游完成了请求，但没有返回可显示文本");
    }
    if (incompleteReason) {
      yield {
        type: "text",
        text: `\n\n> ⚠️ 上游 Responses 返回未完整状态：${incompleteReason}。已保留当前生成内容；可关闭本应用的长度限制或提高服务端限制后重试。`,
      } satisfies StreamChunk;
    }
  } else {
    const json = await res.json();
    const reasoning = extractResponseReasoning(json);
    const text = extractResponseText(json);
    if (reasoning) yield { type: "reasoning", text: reasoning } satisfies StreamChunk;
    if (text) yield { type: "text", text } satisfies StreamChunk;
    const incompleteReason = json?.incomplete_details?.reason ?? json?.response?.incomplete_details?.reason;
    if (incompleteReason) {
      yield {
        type: "text",
        text: `\n\n> ⚠️ 上游 Responses 返回未完整状态：${String(incompleteReason)}。已保留当前生成内容；可关闭本应用的长度限制或提高服务端限制后重试。`,
      } satisfies StreamChunk;
    }
    if (!text && !reasoning) throw new Error("OpenAI Responses 上游没有返回可显示文本");
  }
}

async function* callAnthropic(
  config: ProviderConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
  options?: { forceNonStream?: boolean },
): AsyncGenerator<StreamChunk> {
  const base = normalizeBaseUrl(config.baseUrl, "https://api.anthropic.com/v1");
  const { system, chat } = splitSystem(messages);
  const effort = normalizeReasoningEffort(config.reasoningEffort);
  const stream = options?.forceNonStream ? false : config.stream !== false;
  const body: Record<string, unknown> = {
    model: config.model,
    messages: chat.map((m) => ({ role: m.role, content: m.content })),
    max_tokens: config.maxTokens && config.maxTokens > 0 ? config.maxTokens : 8192,
    temperature: config.temperature,
    stream,
  };
  if (system) body.system = system;
  applyAnthropicReasoning(body, effort);

  const res = await fetchProvider(endpoint(base, "messages"), {
    method: "POST",
    headers: anthropicHeaders(config),
    body: JSON.stringify(body),
    signal,
  }, "anthropic");

  if (stream) {
    let stoppedByLength = false;
    let usage: TokenUsage | null = null;
    for await (const json of iterateSSE(res)) {
      const chunk = extractAnthropicChunk(json);
      if (chunk && chunk.type !== "usage" && chunk.text) yield chunk;
      if (json?.type === "message_delta" && json?.delta?.stop_reason === "max_tokens") {
        stoppedByLength = true;
      }
      const nextUsage = extractProviderUsage(json)
        ?? normalizeTokenUsage({
          input_tokens: json?.message?.usage?.input_tokens ?? json?.usage?.input_tokens,
          output_tokens: json?.usage?.output_tokens ?? json?.message?.usage?.output_tokens,
        });
      if (nextUsage) usage = nextUsage;
    }
    if (usage) yield { type: "usage", usage } satisfies StreamChunk;
    if (stoppedByLength) {
      yield {
        type: "text",
        text: "\n\n> ⚠️ 上游 Anthropic 服务达到 max_tokens 后停止生成。已保留当前内容；可提高最大输出 tokens 后重试。",
      } satisfies StreamChunk;
    }
  } else {
    const json = await res.json();
    const content = Array.isArray(json?.content) ? json.content : [];
    const reasoning = content
      .filter((part: any) => part?.type === "thinking")
      .map((part: any) => part?.thinking ?? "")
      .join("");
    const text = content
      .filter((part: any) => part?.type === "text")
      .map((part: any) => part?.text ?? "")
      .join("");
    if (reasoning) yield { type: "reasoning", text: reasoning } satisfies StreamChunk;
    if (text) yield { type: "text", text } satisfies StreamChunk;
    const usage = extractProviderUsage(json)
      ?? normalizeTokenUsage({
        input_tokens: json?.usage?.input_tokens,
        output_tokens: json?.usage?.output_tokens,
      });
    if (usage) yield { type: "usage", usage } satisfies StreamChunk;
    if (json?.stop_reason === "max_tokens") {
      yield {
        type: "text",
        text: "\n\n> ⚠️ 上游 Anthropic 服务达到 max_tokens 后停止生成。已保留当前内容；可提高最大输出 tokens 后重试。",
      } satisfies StreamChunk;
    }
  }
}

async function* callProvider(
  config: ProviderConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
  options?: { forceNonStream?: boolean },
): AsyncGenerator<StreamChunk> {
  if (config.provider === "anthropic") yield* callAnthropic(config, messages, signal, options);
  else if (config.provider === "openai-responses") yield* callOpenAIResponses(config, messages, signal, options);
  else yield* callOpenAIChat(config, messages, signal, options);
}

function normalizeAgentPrefix(text: string) {
  return text
    .trimStart()
    .replace(/^```(?:json|text)?\s*/i, "")
    .trimStart();
}

function getAgentTextMode(text: string): "pending" | "tool" | "answer" {
  const prefix = normalizeAgentPrefix(text).toUpperCase();
  if (!prefix) return "pending";
  if (prefix.startsWith("TOOL_CALL")) return "tool";
  // Keep buffering only while the partial prefix could still become TOOL_CALL.
  if ("TOOL_CALL".startsWith(prefix)) return "pending";
  return "answer";
}

async function runAgentRound(
  config: ProviderConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
  emit: (chunk: StreamChunk) => void,
) {
  let text = "";
  let mode: "pending" | "tool" | "answer" = "pending";
  let emittedTextLength = 0;
  let usage: TokenUsage | null = null;

  for await (const chunk of callProvider(config, messages, signal)) {
    if (chunk.type === "usage") {
      usage = chunk.usage;
      emit(chunk);
      continue;
    }
    if (!("text" in chunk) || !chunk.text) continue;
    if (chunk.type === "reasoning") {
      emit(chunk);
      continue;
    }

    text += chunk.text;
    if (mode === "answer") {
      if (text.length > emittedTextLength) {
        emit({ type: "text", text: text.slice(emittedTextLength) });
        emittedTextLength = text.length;
      }
      continue;
    }
    if (mode === "tool") continue;

    mode = getAgentTextMode(text);
    if (mode === "answer" && text.length > emittedTextLength) {
      // Flush only the unseen answer so far, then stream later chunks live.
      emit({ type: "text", text: text.slice(emittedTextLength) });
      emittedTextLength = text.length;
    }
  }

  const toolCall = mode === "tool" || mode === "pending"
    ? parseToolCall(text)
    : null;
  if (!toolCall && text.length > emittedTextLength) {
    emit({ type: "text", text: text.slice(emittedTextLength) });
  }
  return { text, toolCall, usage };
}

function buildAgentSystemPrompt(workspaceRoot: string | null) {
  return `你是学习助手，不是自动改代码机器人。

你可以在需要时使用只读工具了解项目，但绝不能修改文件、执行危险命令或编造路径。

工作区：${workspaceRoot || "（尚未绑定，可先 get_workspace_info）"}

可用只读工具（需要时单独一行输出，格式必须严格）：
TOOL_CALL get_workspace_info {}
TOOL_CALL list_dir {"path":"."}
TOOL_CALL read_file {"path":"相对路径","startLine":1,"endLine":120}
TOOL_CALL search_text {"query":"关键词","path":".","maxResults":20}

规则：
1. 一次只调用一个工具。
2. 工具结果返回后继续推理；信息足够时给出最终学习向回答。
3. 最终回答不要包含 TOOL_CALL 行。
4. 解释代码职责、相关文件、概念与练习建议；如需修改，只给建议代码，不要声称已写入磁盘。`;
}

function parseToolCall(text: string): ReadOnlyToolCall | null {
  const match = text.match(/TOOL_CALL\s+([a-z_]+)\s+(\{[\s\S]*\})/i);
  if (!match) return null;
  const name = match[1] as ReadOnlyToolName;
  if (!READ_ONLY_TOOL_NAMES.has(name)) return null;
  try {
    const args = JSON.parse(match[2]);
    if (!args || typeof args !== "object" || Array.isArray(args)) return null;
    return { name, arguments: args as Record<string, unknown> };
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  const payload = (await req.json()) as ChatRequest;
  if (!(["openai-chat", "openai-responses", "anthropic"] as const).includes(payload?.config?.provider)) {
    return Response.json(
      { error: "API 类型缺失或无效，请重新选择并保存 API 配置" },
      { status: 400 },
    );
  }
  if (!payload?.config?.model) {
    return Response.json({ error: "Missing config.model" }, { status: 400 });
  }
  if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
    return Response.json({ error: "Missing messages" }, { status: 400 });
  }

  const agentEnabled = payload.agent?.enabled === true;
  const maxToolCalls = Math.min(
    MAX_AGENT_TOOL_CALLS,
    Math.max(1, Number(payload.agent?.maxToolCalls) || MAX_AGENT_TOOL_CALLS),
  );

  const stream = new ReadableStream({
    async start(controller) {
      try {
        let messages = payload.messages;

        if (payload.search?.enabled === true) {
          const query =
            payload.search.query?.trim() ||
            [...payload.messages]
              .reverse()
              .find((message) => message.role === "user")
              ?.content.trim() ||
            "";

          if (!query) {
            throw new Error("网页搜索失败：缺少可用的搜索关键词");
          }

          controller.enqueue(
            sse("search_started", {
              query,
              provider: payload.search.provider,
            }),
          );

          let results: Awaited<ReturnType<typeof searchWeb>>;
          try {
            results = await searchWeb(query, payload.search, req.signal);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(`网页搜索失败：${message}`);
          }

          if (results.length === 0) {
            throw new Error("网页搜索失败：没有找到可用结果，请更换关键词或搜索服务");
          }

          controller.enqueue(
            sse("search_results", {
              query,
              results: results.map((result, index) => ({
                ...result,
                id: result.url || `search-result-${index + 1}`,
                source: result.provider,
              })),
            }),
          );

          const searchContext = formatSearchContext(results);
          if (searchContext) {
            messages = [
              { role: "system", content: searchContext },
              ...payload.messages,
            ];
          }
        }

        if (agentEnabled) {
          const workspace = await loadWorkspaceConfig();
          messages = [
            { role: "system", content: buildAgentSystemPrompt(workspace?.root ?? null) },
            ...messages,
          ];

          let toolCalls = 0;
          let repeatedToolCalls = 0;
          let previousToolSignature = "";
          while (toolCalls < maxToolCalls) {
            const round = await runAgentRound(
              payload.config,
              messages,
              req.signal,
              (chunk) => {
                if (chunk.type === "usage") {
                  controller.enqueue(sse("usage", { usage: chunk.usage }));
                  return;
                }
                controller.enqueue(
                  chunk.type === "reasoning"
                    ? sse("reasoning", { text: chunk.text })
                    : sse("delta", { text: chunk.text }),
                );
              },
            );
            const { text, toolCall } = round;
            if (!toolCall) {
              break;
            }

            const toolSignature = `${toolCall.name}:${JSON.stringify(toolCall.arguments ?? {})}`;
            repeatedToolCalls = toolSignature === previousToolSignature
              ? repeatedToolCalls + 1
              : 0;
            previousToolSignature = toolSignature;
            if (repeatedToolCalls >= 2) {
              messages = [
                ...messages,
                { role: "assistant", content: text },
                {
                  role: "system",
                  content: "你连续重复了同一个工具调用。请停止调用工具，直接基于已有结果给出最终回答，并说明仍缺少的信息。",
                },
              ];
              const finalRound = await runAgentRound(
                payload.config,
                messages,
                req.signal,
                (chunk) => {
                  if (chunk.type === "usage") {
                    controller.enqueue(sse("usage", { usage: chunk.usage }));
                    return;
                  }
                  controller.enqueue(
                    chunk.type === "reasoning"
                      ? sse("reasoning", { text: chunk.text })
                      : sse("delta", { text: chunk.text }),
                  );
                },
              );
              if (finalRound.toolCall) {
                controller.enqueue(sse("delta", {
                  text: "模型重复请求了同一个工具，已停止工具循环。请缩小问题范围后重试。",
                }));
              }
              break;
            }

            toolCalls += 1;
            controller.enqueue(
              sse("tool_call", {
                id: `tool-${toolCalls}`,
                name: toolCall.name,
                arguments: toolCall.arguments ?? {},
              }),
            );

            let result: unknown;
            let ok = true;
            try {
              result = await executeReadOnlyTool(toolCall);
            } catch (error) {
              ok = false;
              result = {
                error: error instanceof Error ? error.message : String(error),
              };
            }

            controller.enqueue(
              sse("tool_result", {
                id: `tool-${toolCalls}`,
                name: toolCall.name,
                ok,
                result,
              }),
            );

            messages = [
              ...messages,
              { role: "assistant", content: text },
              {
                role: "system",
                content: `只读工具 ${toolCall.name} 结果：\n${JSON.stringify(result, null, 2)}\n\n请继续。若仍需工具，再次输出 TOOL_CALL；否则给出最终学习回答。`,
              },
            ];

            if (toolCalls >= maxToolCalls) {
              const finalMessages: ChatMessage[] = [
                ...messages,
                {
                  role: "system",
                  content: `你已达到本轮 ${maxToolCalls} 次只读工具调用上限。不要再输出 TOOL_CALL；请基于已有工具结果完成回答，并明确指出尚未核实的部分。`,
                },
              ];
              const finalRound = await runAgentRound(
                payload.config,
                finalMessages,
                req.signal,
                (chunk) => {
                  if (chunk.type === "usage") {
                    controller.enqueue(sse("usage", { usage: chunk.usage }));
                    return;
                  }
                  controller.enqueue(
                    chunk.type === "reasoning"
                      ? sse("reasoning", { text: chunk.text })
                      : sse("delta", { text: chunk.text }),
                  );
                },
              );
              if (finalRound.toolCall) {
                controller.enqueue(sse("delta", {
                  text: `已达到 ${maxToolCalls} 次工具调用上限。请缩小问题范围后继续，或根据上方已读取的信息提出更具体的问题。`,
                }));
              }
              break;
            }
          }
        } else {
          for await (const chunk of callProvider(payload.config, messages, req.signal)) {
            if (chunk.type === "usage") {
              controller.enqueue(sse("usage", { usage: chunk.usage }));
              continue;
            }
            if (!("text" in chunk) || !chunk.text) continue;
            if (chunk.type === "reasoning") {
              controller.enqueue(sse("reasoning", { text: chunk.text }));
            } else {
              controller.enqueue(sse("delta", { text: chunk.text }));
            }
          }
        }

        controller.enqueue(sse("done", {}));
      } catch (error) {
        controller.enqueue(
          sse("error", {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
