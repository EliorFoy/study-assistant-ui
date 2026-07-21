import { NextRequest } from "next/server";

import {
  formatSearchContext,
  searchWeb,
  type WebSearchConfig,
} from "@/lib/web-search";

export const runtime = "nodejs";

type ProviderKind = "openai-chat" | "openai-responses" | "anthropic";

type ReasoningEffort = "none" | "low" | "medium" | "high";

type StreamChunk =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string };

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
};

type ChatRequest = {
  config: ProviderConfig;
  messages: ChatMessage[];
  search?: WebSearchConfig;
};

const encoder = new TextEncoder();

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
    // Some local servers send keep-alives or plain text fragments; ignore malformed frames.
    return undefined;
  }
}

const PROVIDER_NAMES: Record<ProviderKind, string> = {
  "openai-chat": "OpenAI Chat",
  "openai-responses": "OpenAI Responses",
  anthropic: "Anthropic Messages",
};

function providerHttpHint(provider: ProviderKind, status: number) {
  if (status === 401 || status === 403) return "请检查 API Key 或自定义鉴权请求头。";
  if (status !== 404) return "";
  if (provider === "openai-chat") {
    return "当前 API 类型会请求 /chat/completions；如果服务只提供 /responses，请切换为 OpenAI Responses。";
  }
  if (provider === "openai-responses") {
    return "当前 API 类型会请求 /responses；请确认 Base URL 和服务类型匹配。";
  }
  return "当前 API 类型会请求 /messages；请确认 Base URL 和服务类型匹配。";
}

async function fetchProvider(
  url: string,
  init: RequestInit,
  provider: ProviderKind,
) {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (init.signal instanceof AbortSignal && init.signal.aborted) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${PROVIDER_NAMES[provider]} 连接失败：${detail}。请确认服务已启动且 Base URL 可访问（${url}）。`,
    );
  }

  if (!response.ok) {
    const detail = await readError(response);
    const hint = providerHttpHint(provider, response.status);
    throw new Error(
      `${PROVIDER_NAMES[provider]} 请求失败 (${response.status})：${detail}${hint ? ` ${hint}` : ""}`,
    );
  }
  return response;
}

function providerStreamError(json: any) {
  const error = json?.error ?? json?.response?.error;
  if (error) {
    if (typeof error === "string") return error;
    if (typeof error?.message === "string") return error.message;
    return JSON.stringify(error);
  }
  if (json?.type === "response.failed") return "模型响应失败";
  if (json?.type === "response.incomplete") {
    const reason = json?.response?.incomplete_details?.reason;
    return reason ? `模型响应未完整完成：${reason}` : "模型响应未完整完成";
  }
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

function extractOpenAIChatDelta(json: any) {
  const choice = json?.choices?.[0];
  const delta = choice?.delta?.content ?? choice?.text;
  if (Array.isArray(delta)) {
    return delta.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("");
  }
  return typeof delta === "string" ? delta : "";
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

function applyOpenAIChatReasoning(body: Record<string, unknown>, effort: ReasoningEffort) {
  // Local Qwen / vLLM style backends commonly honor chat_template_kwargs.
  body.chat_template_kwargs = {
    enable_thinking: effort !== "none",
  };
  // OpenAI reasoning models honor reasoning_effort.
  if (effort !== "none") {
    body.reasoning_effort = effort;
  }
}

function applyOpenAIResponsesReasoning(body: Record<string, unknown>, effort: ReasoningEffort) {
  body.reasoning = { effort };
}

function applyAnthropicReasoning(body: Record<string, unknown>, effort: ReasoningEffort) {
  if (effort === "none") {
    body.thinking = { type: "disabled" };
    return;
  }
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

async function* callOpenAIChat(config: ProviderConfig, messages: ChatMessage[], signal: AbortSignal) {
  const base = normalizeBaseUrl(config.baseUrl, "https://api.openai.com/v1");
  const { system, chat } = splitSystem(messages);
  const effort = normalizeReasoningEffort(config.reasoningEffort);
  const body: Record<string, unknown> = {
    model: config.model,
    messages: system ? [{ role: "system" as const, content: system }, ...chat] : chat,
    temperature: config.temperature,
    max_tokens: config.maxTokens,
    stream: config.stream !== false,
  };
  applyOpenAIChatReasoning(body, effort);
  const res = await fetchProvider(endpoint(base, "chat/completions"), {
    method: "POST",
    headers: openAIHeaders(config),
    body: JSON.stringify(body),
    signal,
  }, "openai-chat");

  if (body.stream === true) {
    for await (const json of iterateSSE(res)) {
      const delta = extractOpenAIChatDelta(json);
      if (delta) yield { type: "text", text: delta } satisfies StreamChunk;
      const choiceDelta = json?.choices?.[0]?.delta;
      const streamingReasoning = [
        choiceDelta?.reasoning,
        choiceDelta?.reasoning_content,
        choiceDelta?.reasoning_text,
      ].find((value: unknown) => typeof value === "string" && value.trim());
      if (typeof streamingReasoning === "string") {
        yield { type: "reasoning", text: streamingReasoning } satisfies StreamChunk;
      }
    }
  } else {
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content;
    const reasoning = extractOpenAIChatReasoning(json);
    if (reasoning) yield { type: "reasoning", text: reasoning } satisfies StreamChunk;
    const text = Array.isArray(content)
      ? content.map((part: any) => (typeof part === "string" ? part : part?.text ?? "")).join("")
      : content ?? "";
    if (text) yield { type: "text", text } satisfies StreamChunk;
  }
}

async function* callOpenAIResponses(config: ProviderConfig, messages: ChatMessage[], signal: AbortSignal) {
  const base = normalizeBaseUrl(config.baseUrl, "https://api.openai.com/v1");
  const { system, chat } = splitSystem(messages);
  const effort = normalizeReasoningEffort(config.reasoningEffort);
  const body: Record<string, unknown> = {
    model: config.model,
    input: chat.map((m) => ({ role: m.role, content: m.content })),
    temperature: config.temperature,
    max_output_tokens: config.maxTokens,
    stream: config.stream !== false,
  };
  if (system) body.instructions = system;
  applyOpenAIResponsesReasoning(body, effort);

  const res = await fetchProvider(endpoint(base, "responses"), {
    method: "POST",
    headers: openAIHeaders(config),
    body: JSON.stringify(body),
    signal,
  }, "openai-responses");

  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (body.stream === true && contentType.includes("text/event-stream")) {
    let emittedText = false;
    let emittedReasoning = false;
    let completedText = "";
    let completedReasoning = "";
    for await (const json of iterateSSE(res)) {
      // Only consume full reasoning tokens. This proxy also mirrors the same
      // content as reasoning_summary_text; using both duplicates the UI text.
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
      if (json?.type === "response.completed") {
        completedText = extractResponseText(json.response);
        completedReasoning = extractResponseReasoning(json.response);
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
  } else {
    const json = await res.json();
    const reasoning = extractResponseReasoning(json);
    const text = extractResponseText(json);
    if (reasoning) yield { type: "reasoning", text: reasoning } satisfies StreamChunk;
    if (text) yield { type: "text", text } satisfies StreamChunk;
    if (!text && !reasoning) throw new Error("OpenAI Responses 上游没有返回可显示文本");
  }
}

async function* callAnthropic(config: ProviderConfig, messages: ChatMessage[], signal: AbortSignal) {
  const base = normalizeBaseUrl(config.baseUrl, "https://api.anthropic.com/v1");
  const { system, chat } = splitSystem(messages);
  const effort = normalizeReasoningEffort(config.reasoningEffort);
  const body: Record<string, unknown> = {
    model: config.model,
    messages: chat.map((m) => ({ role: m.role, content: m.content })),
    max_tokens: config.maxTokens ?? 4096,
    temperature: config.temperature,
    stream: config.stream !== false,
  };
  if (system) body.system = system;
  applyAnthropicReasoning(body, effort);

  const res = await fetchProvider(endpoint(base, "messages"), {
    method: "POST",
    headers: anthropicHeaders(config),
    body: JSON.stringify(body),
    signal,
  }, "anthropic");

  if (body.stream === true) {
    for await (const json of iterateSSE(res)) {
      const chunk = extractAnthropicChunk(json);
      if (chunk?.text) yield chunk;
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
  }
}

async function* callProvider(
  config: ProviderConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
): AsyncGenerator<StreamChunk> {
  if (config.provider === "anthropic") yield* callAnthropic(config, messages, signal);
  else if (config.provider === "openai-responses") yield* callOpenAIResponses(config, messages, signal);
  else yield* callOpenAIChat(config, messages, signal);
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

        for await (const chunk of callProvider(payload.config, messages, req.signal)) {
          if (!chunk.text) continue;
          if (chunk.type === "reasoning") {
            controller.enqueue(sse("reasoning", { text: chunk.text }));
          } else {
            controller.enqueue(sse("delta", { text: chunk.text }));
          }
        }
        controller.enqueue(sse("done", {}));
      } catch (error) {
        controller.enqueue(sse("error", { message: error instanceof Error ? error.message : String(error) }));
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
    },
  });
}
