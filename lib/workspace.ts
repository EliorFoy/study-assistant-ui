import { spawn } from "node:child_process";
import { access, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { constants as fsConstants } from "node:fs";

export const WORKSPACE_IGNORES = new Set([
  "node_modules",
  ".git",
  ".next",
  "dist",
  "out",
  "build",
  ".data",
  ".turbo",
  "coverage",
  ".cache",
]);

export const MAX_READ_BYTES = 200_000;
export const MAX_SEARCH_RESULTS = 50;
export const MAX_LIST_ENTRIES = 500;

const dataDir = path.join(process.cwd(), ".data");
const workspaceFile = path.join(dataDir, "workspace.json");

export type WorkspaceConfig = {
  root: string;
  updatedAt: string;
};

export type WorkspaceEntry = {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
};

export type SearchHit = {
  path: string;
  line: number;
  column: number;
  preview: string;
};

export type ReadOnlyToolName =
  | "list_dir"
  | "read_file"
  | "search_text"
  | "get_workspace_info";

export type ReadOnlyToolCall = {
  name: ReadOnlyToolName;
  arguments?: Record<string, unknown>;
};

function isWindowsDrivePath(value: string) {
  return /^[a-zA-Z]:[\\/]/.test(value);
}

export function normalizeWorkspaceRoot(root: string) {
  const trimmed = root.trim().replace(/[\\/]+$/, "");
  if (!trimmed) throw new Error("工作区路径不能为空");
  const resolved = path.resolve(trimmed);
  if (!path.isAbsolute(resolved) && !isWindowsDrivePath(resolved)) {
    throw new Error("请提供绝对路径，例如 F:\\code\\my-project");
  }
  return resolved;
}

export async function loadWorkspaceConfig(): Promise<WorkspaceConfig | null> {
  try {
    const raw = await readFile(workspaceFile, "utf8");
    const parsed = JSON.parse(raw) as Partial<WorkspaceConfig>;
    if (!parsed.root || typeof parsed.root !== "string") return null;
    return {
      root: normalizeWorkspaceRoot(parsed.root),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function saveWorkspaceConfig(root: string): Promise<WorkspaceConfig> {
  const normalized = normalizeWorkspaceRoot(root);
  await access(normalized, fsConstants.R_OK);
  const info = await stat(normalized);
  if (!info.isDirectory()) throw new Error("目标不是目录");

  const config: WorkspaceConfig = {
    root: normalized,
    updatedAt: new Date().toISOString(),
  };
  await mkdir(dataDir, { recursive: true });
  await writeFile(workspaceFile, JSON.stringify(config, null, 2), "utf8");
  return config;
}

export async function resolveWorkspacePath(relativePath = ".") {
  const config = await loadWorkspaceConfig();
  if (!config) throw new Error("尚未绑定工作区，请先选择项目目录");

  const root = config.root;
  const joined = path.resolve(root, relativePath || ".");
  const relative = path.relative(root, joined);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("禁止访问工作区之外的路径");
  }
  return { root, absolute: joined, relative: relative.replace(/\\/g, "/") || "." };
}

function shouldIgnoreName(name: string) {
  return WORKSPACE_IGNORES.has(name) || name === ".env" || name.startsWith(".env.");
}

export async function listWorkspaceEntries(relativePath = ".") {
  const { absolute, relative } = await resolveWorkspacePath(relativePath);
  const info = await stat(absolute);
  if (!info.isDirectory()) throw new Error("目标不是文件夹");

  const names = await readdir(absolute);
  const entries: WorkspaceEntry[] = [];
  for (const name of names) {
    if (shouldIgnoreName(name)) continue;
    const childAbs = path.join(absolute, name);
    try {
      const childInfo = await stat(childAbs);
      const childRel = path.posix.join(relative === "." ? "" : relative, name).replace(/^\//, "") || name;
      entries.push({
        name,
        path: childRel.replace(/\\/g, "/"),
        type: childInfo.isDirectory() ? "directory" : "file",
        size: childInfo.isFile() ? childInfo.size : undefined,
      });
    } catch {
      // Skip entries we cannot stat.
    }
    if (entries.length >= MAX_LIST_ENTRIES) break;
  }

  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
    return a.name.localeCompare(b.name, "en");
  });
  return entries;
}

export function detectLanguage(filePath: string) {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".ts": "typescript",
    ".tsx": "typescript",
    ".js": "javascript",
    ".jsx": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".json": "json",
    ".md": "markdown",
    ".css": "css",
    ".scss": "scss",
    ".html": "html",
    ".py": "python",
    ".rs": "rust",
    ".go": "go",
    ".java": "java",
    ".yml": "yaml",
    ".yaml": "yaml",
    ".toml": "toml",
    ".sh": "shell",
    ".ps1": "powershell",
    ".sql": "sql",
  };
  return map[ext] || "plaintext";
}

export async function readWorkspaceFile(relativePath: string, options?: {
  startLine?: number;
  endLine?: number;
}) {
  const { absolute, relative } = await resolveWorkspacePath(relativePath);
  const info = await stat(absolute);
  if (!info.isFile()) throw new Error("目标不是文件");
  if (info.size > MAX_READ_BYTES) {
    throw new Error(`文件过大（超过 ${MAX_READ_BYTES} 字节），请指定行范围或更换更小文件`);
  }

  const raw = await readFile(absolute);
  // Reject obvious binary by checking for NUL bytes in the first chunk.
  if (raw.includes(0)) throw new Error("暂不支持读取二进制文件");
  const text = raw.toString("utf8");
  const lines = text.length === 0 ? [""] : text.split(/\r?\n/);
  const total = Math.max(1, lines.length);
  const rawStart = options?.startLine;
  const rawEnd = options?.endLine;
  const startLine = Math.max(1, Number.isFinite(rawStart as number) && (rawStart as number) > 0 ? Number(rawStart) : 1);
  const endLine = Math.min(
    total,
    Number.isFinite(rawEnd as number) && (rawEnd as number) > 0 ? Number(rawEnd) : total,
  );
  if (startLine > endLine) throw new Error("无效的行范围");
  const slice = lines.slice(startLine - 1, endLine).join("\n");

  return {
    path: relative,
    size: info.size,
    startLine,
    endLine,
    totalLines: lines.length,
    content: slice,
    language: detectLanguage(relative),
  };
}

export async function writeWorkspaceFile(relativePath: string, content: string) {
  const { absolute, relative } = await resolveWorkspacePath(relativePath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content, "utf8");
  const info = await stat(absolute);
  return {
    path: relative,
    size: info.size,
    savedAt: new Date().toISOString(),
  };
}

export async function createWorkspaceFile(relativePath: string) {
  const clean = relativePath.trim().replace(/[\/]+$/, "");
  if (!clean || clean === ".") throw new Error("请提供文件路径");
  const { absolute, relative } = await resolveWorkspacePath(clean);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, "", { encoding: "utf8", flag: "wx" });
  return {
    path: relative,
    createdAt: new Date().toISOString(),
  };
}

export async function createWorkspaceDirectory(relativePath: string) {
  const clean = relativePath.trim().replace(/[\/]+$/, "");
  if (!clean || clean === ".") throw new Error("请提供文件夹路径");
  const { absolute, relative } = await resolveWorkspacePath(clean);
  await mkdir(absolute, { recursive: false });
  return {
    path: relative,
    createdAt: new Date().toISOString(),
  };
}

export async function searchWorkspaceText(query: string, options?: {
  maxResults?: number;
  pathPrefix?: string;
}) {
  const q = query.trim();
  if (!q) throw new Error("搜索关键词不能为空");
  if (q.length > 200) throw new Error("搜索关键词过长");

  const maxResults = Math.min(MAX_SEARCH_RESULTS, Math.max(1, options?.maxResults ?? 30));
  const { root } = await resolveWorkspacePath(options?.pathPrefix || ".");
  const hits: SearchHit[] = [];

  async function walk(dirAbs: string, rel: string) {
    if (hits.length >= maxResults) return;
    let names: string[] = [];
    try {
      names = await readdir(dirAbs);
    } catch {
      return;
    }
    for (const name of names) {
      if (hits.length >= maxResults) return;
      if (shouldIgnoreName(name)) continue;
      const childAbs = path.join(dirAbs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      let childInfo;
      try {
        childInfo = await stat(childAbs);
      } catch {
        continue;
      }
      if (childInfo.isDirectory()) {
        await walk(childAbs, childRel);
        continue;
      }
      if (!childInfo.isFile() || childInfo.size > MAX_READ_BYTES) continue;
      let text = "";
      try {
        const raw = await readFile(childAbs);
        if (raw.includes(0)) continue;
        text = raw.toString("utf8");
      } catch {
        continue;
      }
      const lines = text.length === 0 ? [""] : text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const column = lines[i].indexOf(q);
        if (column < 0) continue;
        hits.push({
          path: childRel.replace(/\\/g, "/"),
          line: i + 1,
          column: column + 1,
          preview: lines[i].trim().slice(0, 240),
        });
        if (hits.length >= maxResults) return;
      }
    }
  }

  await walk(root, "");
  return hits;
}

export function languageFromPath(filePath: string) {
  return detectLanguage(filePath);
}

const ALLOWED_TERMINAL_PREFIXES = [
  "node ",
  "npm ",
  "npx ",
  "pnpm ",
  "yarn ",
  "python ",
  "python3 ",
  "py ",
  "tsc ",
  "git status",
  "git diff",
  "git log",
  "git branch",
  "dir",
  "ls",
  "pwd",
  "echo ",
  "type ",
  "cat ",
  "rg ",
  "findstr ",
];

export function assertAllowedTerminalCommand(command: string) {
  const normalized = command.trim().replace(/\s+/g, " ");
  if (!normalized) throw new Error("命令不能为空");
  if (normalized.length > 500) throw new Error("命令过长");
  if (/[;&|<>`]/.test(normalized)) {
    throw new Error("仅允许字母数字空格及 ./-/_ 字符");
  }
  const lower = normalized.toLowerCase();
  const allowed = ALLOWED_TERMINAL_PREFIXES.some((prefix) => {
    const p = prefix.toLowerCase();
    return lower === p.trim() || lower.startsWith(p);
  });
  if (!allowed) {
    throw new Error("仅支持白名单命令: npm/node/python/git 等");
  }
  return normalized;
}

export async function runWorkspaceCommand(command: string, options?: {
  timeoutMs?: number;
  cwd?: string;
}) {
  const safeCommand = assertAllowedTerminalCommand(command);
  const { root } = await resolveWorkspacePath(options?.cwd || ".");
  const timeoutMs = Math.min(60_000, Math.max(3_000, options?.timeoutMs ?? 20_000));

  return await new Promise<{
    command: string;
    cwd: string;
    code: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
  }>((resolvePromise, rejectPromise) => {
    const isWin = process.platform === "win32";
    const child = spawn(isWin ? "cmd.exe" : "bash", isWin ? ["/d", "/s", "/c", safeCommand] : ["-lc", safeCommand], {
      cwd: root,
      env: {
        ...process.env,
        FORCE_COLOR: "0",
      },
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 80_000) stdout = `${stdout.slice(0, 80_000)}\n...[stdout truncated]`;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 40_000) stderr = `${stderr.slice(0, 40_000)}\n...[stderr truncated]`;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({
        command: safeCommand,
        cwd: root,
        code,
        stdout,
        stderr,
        timedOut,
      });
    });
  });
}

export async function executeReadOnlyTool(call: ReadOnlyToolCall) {
  const args = call.arguments ?? {};
  switch (call.name) {
    case "get_workspace_info": {
      const config = await loadWorkspaceConfig();
      return {
        bound: Boolean(config),
        root: config?.root ?? null,
        updatedAt: config?.updatedAt ?? null,
      };
    }
    case "list_dir": {
      const dirPath = typeof args.path === "string" ? args.path : ".";
      const entries = await listWorkspaceEntries(dirPath);
      return { path: dirPath, entries };
    }
    case "read_file": {
      const filePath = typeof args.path === "string" ? args.path : "";
      if (!filePath) throw new Error("read_file 需要 path");
      return await readWorkspaceFile(filePath, {
        startLine: typeof args.startLine === "number" ? args.startLine : undefined,
        endLine: typeof args.endLine === "number" ? args.endLine : undefined,
      });
    }
    case "search_text": {
      const query = typeof args.query === "string" ? args.query : "";
      const hits = await searchWorkspaceText(query, {
        maxResults: typeof args.maxResults === "number" ? args.maxResults : undefined,
        pathPrefix: typeof args.path === "string" ? args.path : undefined,
      });
      return { query, hits };
    }
    default:
      throw new Error(`未知工具: ${String((call as { name?: string }).name)}`);
  }
}

export const READ_ONLY_TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "get_workspace_info",
      description: "获取当前绑定工作区的基本信息（是否绑定、根路径、更新时间）。",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "列出工作区目录下的文件和子目录（自动跳过 node_modules/.git 等）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "相对路径，默认为当前目录 ." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "读取工作区中的文本文件内容，可按行范围截取。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "文件相对路径" },
          startLine: { type: "integer", minimum: 1 },
          endLine: { type: "integer", minimum: 1 },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_text",
      description: "在工作区文本文件中搜索关键词，返回路径与行号预览。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          path: { type: "string", description: "可选，限制搜索子目录" },
          maxResults: { type: "integer", minimum: 1, maximum: 50 },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
] as const;

