import { NextRequest } from "next/server";

export const runtime = "nodejs";

type ProviderKind = "openai-chat" | "openai-responses" | "anthropic";

type ModelsRequest = {
  provider?: ProviderKind;
  baseUrl?: string;
  apiKey?: string;
  anthropicVersion?: string;
  headers?: Record<string, string>;
};

const MODELS_TIMEOUT_MS = 20_000;

function normalizeBaseUrl(value: string) {
  return value.trim().replace(/\/+$/, "");
}

function endpoint(baseUrl: string, suffix: string) {
  const cleanSuffix = suffix.replace(/^\/+/, "");
  if (baseUrl.endsWith(`/${cleanSuffix}`)) return baseUrl;
  return `${baseUrl}/${cleanSuffix}`;
}

function parseHeaders(headers?: Record<string, string>) {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.trim() && value.trim()) result[key.trim()] = value.trim();
  }
  return result;
}

function extractModelId(value: unknown) {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  const item = value as Record<string, unknown>;
  for (const candidate of [item.id, item.model, item.name, item.model_name]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

function extractModels(payload: unknown) {
  const json = payload && typeof payload === "object"
    ? payload as Record<string, unknown>
    : {};
  const result = json.result && typeof json.result === "object"
    ? json.result as Record<string, unknown>
    : {};
  const candidates = [
    Array.isArray(payload) ? payload : undefined,
    json.data,
    json.models,
    result.data,
    result.models,
  ].find(Array.isArray) as unknown[] | undefined;

  const seen = new Set<string>();
  return (candidates ?? [])
    .map(extractModelId)
    .filter((model) => {
      if (!model || seen.has(model.toLowerCase())) return false;
      seen.add(model.toLowerCase());
      return true;
    })
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
}

async function readError(response: Response) {
  const text = await response.text().catch(() => "");
  if (!text) return `${response.status} ${response.statusText}`;
  try {
    const json = JSON.parse(text);
    return String(json?.error?.message ?? json?.message ?? text).slice(0, 800);
  } catch {
    return text.slice(0, 800);
  }
}

export async function POST(request: NextRequest) {
  const payload = (await request.json()) as ModelsRequest;
  const provider = payload.provider;
  if (provider !== "openai-chat" && provider !== "openai-responses" && provider !== "anthropic") {
    return Response.json({ error: "API 类型无效" }, { status: 400 });
  }

  const baseUrl = normalizeBaseUrl(payload.baseUrl ?? "");
  if (!baseUrl) {
    return Response.json({ error: "请先填写 Base URL" }, { status: 400 });
  }

  let url: URL;
  try {
    url = new URL(endpoint(baseUrl, "models"));
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
  } catch {
    return Response.json({ error: "Base URL 不是有效的 HTTP 或 HTTPS 地址" }, { status: 400 });
  }

  const customHeaders = parseHeaders(payload.headers);
  const headers: Record<string, string> = provider === "anthropic"
    ? {
        Accept: "application/json",
        ...(payload.apiKey ? { "x-api-key": payload.apiKey } : {}),
        "anthropic-version": payload.anthropicVersion || "2023-06-01",
        ...customHeaders,
      }
    : {
        Accept: "application/json",
        ...(payload.apiKey ? { Authorization: `Bearer ${payload.apiKey}` } : {}),
        ...customHeaders,
      };

  const timeoutSignal = AbortSignal.timeout(MODELS_TIMEOUT_MS);
  const signal = AbortSignal.any([request.signal, timeoutSignal]);
  try {
    const response = await fetch(url, { method: "GET", headers, signal });
    if (!response.ok) {
      const detail = await readError(response);
      return Response.json({ error: `获取模型列表失败：${detail}` }, { status: response.status });
    }
    const json = await response.json();
    const models = extractModels(json);
    if (!models.length) {
      return Response.json({ error: "服务已响应，但没有找到可识别的模型名称" }, { status: 502 });
    }
    return Response.json({ models });
  } catch (error) {
    const message = timeoutSignal.aborted && !request.signal.aborted
      ? `获取模型列表超时（${MODELS_TIMEOUT_MS / 1000} 秒）`
      : error instanceof Error
        ? error.message
        : "获取模型列表失败";
    return Response.json({ error: message }, { status: 502 });
  }
}
