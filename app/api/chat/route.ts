import { NextRequest } from "next/server";

export const runtime = "nodejs";

type ProviderKind = "openai-chat" | "openai-responses" | "anthropic";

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
};

type ChatRequest = {
  config: ProviderConfig;
  messages: ChatMessage[];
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

async function parseSSE(res: Response, onJson: (json: any) => void) {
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
      const dataLines = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart());
      if (!dataLines.length) continue;
      const data = dataLines.join("\n").trim();
      if (!data || data === "[DONE]") continue;
      try {
        onJson(JSON.parse(data));
      } catch {
        // Some local servers send keep-alives or plain text fragments; ignore malformed frames.
      }
    }
  }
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
      const dataLines = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart());
      if (!dataLines.length) continue;
      const data = dataLines.join("\n").trim();
      if (!data || data === "[DONE]") continue;
      try {
        yield JSON.parse(data);
      } catch {
        // Some local servers send keep-alives or plain text fragments; ignore malformed frames.
      }
    }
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

function extractResponsesDelta(json: any) {
  if (json?.type === "response.output_text.delta" && typeof json.delta === "string") return json.delta;
  if (json?.type === "response.refusal.delta" && typeof json.delta === "string") return json.delta;
  if (json?.type === "response.reasoning_summary_text.delta" && typeof json.delta === "string") return json.delta;
  return "";
}

function extractAnthropicDelta(json: any) {
  if (json?.type === "content_block_delta" && json?.delta?.type === "text_delta") return json.delta.text ?? "";
  if (json?.type === "content_block_delta" && json?.delta?.type === "thinking_delta") return json.delta.thinking ?? "";
  return "";
}

function extractResponseText(json: any) {
  if (typeof json?.output_text === "string") return json.output_text;
  const output = json?.output;
  if (!Array.isArray(output)) return "";
  return output
    .flatMap((item: any) => (Array.isArray(item?.content) ? item.content : []))
    .map((part: any) => part?.text ?? part?.transcript ?? "")
    .join("");
}

async function* callOpenAIChat(config: ProviderConfig, messages: ChatMessage[], signal: AbortSignal) {
  const base = normalizeBaseUrl(config.baseUrl, "https://api.openai.com/v1");
  const body = {
    model: config.model,
    messages,
    temperature: config.temperature,
    max_tokens: config.maxTokens,
    stream: config.stream !== false,
  };
  const res = await fetch(endpoint(base, "chat/completions"), {
    method: "POST",
    headers: openAIHeaders(config),
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(await readError(res));

  if (body.stream) {
    for await (const json of iterateSSE(res)) {
      const delta = extractOpenAIChatDelta(json);
      if (delta) yield delta;
    }
  } else {
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content;
    yield Array.isArray(content)
      ? content.map((part: any) => (typeof part === "string" ? part : part?.text ?? "")).join("")
      : content ?? "";
  }
}

async function* callOpenAIResponses(config: ProviderConfig, messages: ChatMessage[], signal: AbortSignal) {
  const base = normalizeBaseUrl(config.baseUrl, "https://api.openai.com/v1");
  const { system, chat } = splitSystem(messages);
  const body: Record<string, unknown> = {
    model: config.model,
    input: chat.map((m) => ({ role: m.role, content: m.content })),
    temperature: config.temperature,
    max_output_tokens: config.maxTokens,
    stream: config.stream !== false,
  };
  if (system) body.instructions = system;

  const res = await fetch(endpoint(base, "responses"), {
    method: "POST",
    headers: openAIHeaders(config),
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(await readError(res));

  if (body.stream) {
    for await (const json of iterateSSE(res)) {
      const delta = extractResponsesDelta(json);
      if (delta) yield delta;
    }
  } else {
    const json = await res.json();
    yield extractResponseText(json);
  }
}

async function* callAnthropic(config: ProviderConfig, messages: ChatMessage[], signal: AbortSignal) {
  const base = normalizeBaseUrl(config.baseUrl, "https://api.anthropic.com/v1");
  const { system, chat } = splitSystem(messages);
  const body: Record<string, unknown> = {
    model: config.model,
    messages: chat.map((m) => ({ role: m.role, content: m.content })),
    max_tokens: config.maxTokens ?? 4096,
    temperature: config.temperature,
    stream: config.stream !== false,
  };
  if (system) body.system = system;

  const res = await fetch(endpoint(base, "messages"), {
    method: "POST",
    headers: anthropicHeaders(config),
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(await readError(res));

  if (body.stream) {
    for await (const json of iterateSSE(res)) {
      const delta = extractAnthropicDelta(json);
      if (delta) yield delta;
    }
  } else {
    const json = await res.json();
    const text = Array.isArray(json?.content)
      ? json.content.map((part: any) => (part?.type === "text" ? part.text : "")).join("")
      : "";
    yield text;
  }
}

async function* callProvider(config: ProviderConfig, messages: ChatMessage[], signal: AbortSignal) {
  if (config.provider === "anthropic") yield* callAnthropic(config, messages, signal);
  else if (config.provider === "openai-responses") yield* callOpenAIResponses(config, messages, signal);
  else yield* callOpenAIChat(config, messages, signal);
}

export async function POST(req: NextRequest) {
  const payload = (await req.json()) as ChatRequest;
  if (!payload?.config?.model) {
    return Response.json({ error: "Missing config.model" }, { status: 400 });
  }
  if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
    return Response.json({ error: "Missing messages" }, { status: 400 });
  }

  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const text of callProvider(payload.config, payload.messages, req.signal)) {
          if (text) controller.enqueue(sse("delta", { text }));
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
