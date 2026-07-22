import { NextRequest } from "next/server";
import {
  createWorkspaceDirectory,
  createWorkspaceFile,
  detectLanguage as languageFromPath,
  listWorkspaceEntries,
  loadWorkspaceConfig,
  readWorkspaceFile,
  runWorkspaceCommand,
  saveWorkspaceConfig,
  searchWorkspaceText,
  writeWorkspaceFile,
} from "@/lib/workspace";

export const runtime = "nodejs";

function errorResponse(error: unknown, status = 400) {
  return Response.json(
    { error: error instanceof Error ? error.message : String(error) },
    { status },
  );
}

export async function GET(req: NextRequest) {
  try {
    const action = req.nextUrl.searchParams.get("action") || "info";

    if (action === "info") {
      const config = await loadWorkspaceConfig();
      return Response.json({
        bound: Boolean(config),
        root: config?.root ?? null,
        updatedAt: config?.updatedAt ?? null,
      });
    }

    if (action === "list") {
      const dirPath = req.nextUrl.searchParams.get("path") || ".";
      const entries = await listWorkspaceEntries(dirPath);
      return Response.json({ path: dirPath, entries });
    }

    if (action === "read") {
      const filePath = req.nextUrl.searchParams.get("path");
      if (!filePath) throw new Error("缺少 path");
      const startRaw = req.nextUrl.searchParams.get("startLine");
      const endRaw = req.nextUrl.searchParams.get("endLine");
      const startLine = startRaw && startRaw.trim() ? Number(startRaw) : undefined;
      const endLine = endRaw && endRaw.trim() ? Number(endRaw) : undefined;
      const file = await readWorkspaceFile(filePath, {
        startLine: startLine != null && Number.isFinite(startLine) && startLine > 0 ? startLine : undefined,
        endLine: endLine != null && Number.isFinite(endLine) && endLine > 0 ? endLine : undefined,
      });
      return Response.json({
        ...file,
        language: languageFromPath(file.path),
      });
    }

    if (action === "search") {
      const query = req.nextUrl.searchParams.get("query") || "";
      const pathPrefix = req.nextUrl.searchParams.get("path") || undefined;
      const maxResults = Number(req.nextUrl.searchParams.get("maxResults") || "");
      const hits = await searchWorkspaceText(query, {
        pathPrefix,
        maxResults: Number.isFinite(maxResults) ? maxResults : undefined,
      });
      return Response.json({ query, hits });
    }

    throw new Error(`未知 action: ${action}`);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: string;
      root?: string;
      path?: string;
      content?: string;
      command?: string;
      query?: string;
      startLine?: number;
      endLine?: number;
      maxResults?: number;
    };

    const action = body.action || "";

    if (action === "bind") {
      if (!body.root) throw new Error("请提供工作区绝对路径 root");
      const config = await saveWorkspaceConfig(body.root);
      return Response.json({ ok: true, ...config });
    }



    if (action === "create-file") {
      if (!body.path) throw new Error("新建文件需要 path");
      const result = await createWorkspaceFile(body.path);
      return Response.json({ ok: true, ...result });
    }

    if (action === "mkdir") {
      if (!body.path) throw new Error("新建文件夹需要 path");
      const result = await createWorkspaceDirectory(body.path);
      return Response.json({ ok: true, ...result });
    }

    if (action === "save") {
      if (!body.path || typeof body.content !== "string") {
        throw new Error("保存文件需要 path 与 content");
      }
      const result = await writeWorkspaceFile(body.path, body.content);
      return Response.json({ ok: true, ...result });
    }

    if (action === "search") {
      const hits = await searchWorkspaceText(body.query || "", {
        pathPrefix: body.path,
        maxResults: body.maxResults,
      });
      return Response.json({ query: body.query || "", hits });
    }

    if (action === "run") {
      if (!body.command) throw new Error("缺少 command");
      const result = await runWorkspaceCommand(body.command);
      return Response.json({ ok: true, ...result });
    }

    throw new Error(`未知 action: ${action}`);
  } catch (error) {
    return errorResponse(error);
  }
}
